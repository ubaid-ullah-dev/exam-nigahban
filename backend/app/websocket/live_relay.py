"""Connection relay for the optional live camera wall (Phase L1).

Live video travels directly between browsers (WebRTC): student -> admin.
The server never sees a video frame. It only passes the small connection
messages (offers, answers, network candidates) between the two browsers,
and only while an administrator has live view ON for that exam.

Everything here is in memory, which is why the API runs with one worker
(see backend/Procfile): a student and the admin watching them always meet
in the same process.

Message shapes
--------------
student -> server   {"type": "signal", "to": <viewer>, "data": {...}}
server  -> student  {"type": "live_state", "on": bool}
                    {"type": "viewer_join" | "viewer_leave", "viewer": <id>}
                    {"type": "signal", "from": <viewer>, "data": {...}}
                    {"type": "quality", "from": <viewer>, "level": "tile"|"peek"}
                    {"type": "screen", "from": <viewer>, "on": bool}
admin   -> server   {"type": "watch" | "unwatch", "session_id": n}
                    {"type": "signal", "session_id": n, "data": {...}}
                    {"type": "quality", "session_id": n, "level": "tile"|"peek"}
                    {"type": "screen", "session_id": n, "on": bool}
server  -> admin    {"type": "hello", "viewer": <id>}
                    {"type": "presence", "session_id": n, "exam_id": n, "online": bool}
                    {"type": "signal", "session_id": n, "data": {...}}
                    {"type": "watch_ended", "session_id": n, "reason": str}
                    {"type": "live_stopped", "exam_id": n}
                    {"type": "error", "session_id": n|None, "reason": str}
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from dataclasses import dataclass, field

from fastapi import WebSocket

logger = logging.getLogger(__name__)

# A student's camera can be watched by at most this many admins at once:
# each viewer is a separate upload from the student's computer.
MAX_VIEWERS_PER_STUDENT = 3
# Connection messages are small (an offer is a few KB); anything larger is
# not a connection message.
MAX_MESSAGE_BYTES = 64_000
QUALITY_LEVELS = {"tile", "peek"}
# One admin tab can receive at most this many candidates at once (the
# grid pages through more), protecting the admin's computer and network.
MAX_WATCHES_PER_ADMIN = 60
# Per connection: a burst of RATE_BURST messages, refilled at RATE_PER_SEC.
# Real connection set-up needs a few dozen messages; anything faster is
# dropped so one misbehaving browser cannot flood the relay.
RATE_PER_SEC = 30
RATE_BURST = 120
# A "live check" (one candidate, opened from a violation review) lasts this
# long unless the reviewing page renews it.
LIVE_CHECK_SECONDS = 120


@dataclass
class _Student:
    websocket: WebSocket
    exam_id: int
    viewers: set[str] = field(default_factory=set)


@dataclass
class _Admin:
    websocket: WebSocket
    admin_id: int
    watching: set[int] = field(default_factory=set)


async def _send(websocket: WebSocket, message: dict) -> bool:
    try:
        await websocket.send_json(message)
        return True
    except Exception:  # a closed socket is cleaned up by its own handler
        return False


def message_too_large(message: dict) -> bool:
    return len(json.dumps(message, separators=(",", ":"))) > MAX_MESSAGE_BYTES


class _RateLimiter:
    """Token bucket per connection key."""

    def __init__(self, per_sec: float = RATE_PER_SEC, burst: int = RATE_BURST) -> None:
        self.per_sec = per_sec
        self.burst = burst
        self._buckets: dict[str, tuple[float, float]] = {}

    def allow(self, key: str, now: float | None = None) -> bool:
        now = time.monotonic() if now is None else now
        tokens, last = self._buckets.get(key, (float(self.burst), now))
        tokens = min(self.burst, tokens + (now - last) * self.per_sec)
        if tokens < 1:
            self._buckets[key] = (tokens, now)
            return False
        self._buckets[key] = (tokens - 1, now)
        return True

    def forget(self, key: str) -> None:
        self._buckets.pop(key, None)


class LiveRelay:
    def __init__(self) -> None:
        self._students: dict[int, _Student] = {}
        self._admins: dict[str, _Admin] = {}
        self._rate = _RateLimiter()
        # Live checks: one candidate made watchable while an admin reviews
        # one of their violations, even when live view is off for the exam.
        self._grants: dict[int, float] = {}  # session_id -> monotonic expiry
        self._grant_tasks: dict[int, asyncio.Task] = {}
        # Exams whose live view is ON, as last reported.
        self._live_exams: set[int] = set()

    def allow_message(self, key: str) -> bool:
        """False when this connection is sending too fast (message dropped)."""
        return self._rate.allow(key)

    # -- students -----------------------------------------------------------
    async def add_student(self, session_id: int, exam_id: int, websocket: WebSocket, live_on: bool) -> None:
        if live_on:
            self._live_exams.add(exam_id)
        live_on = live_on or self.has_grant(session_id)
        previous = self._students.get(session_id)
        if previous is not None:
            # A reconnect (new tab, network blip) replaces the old socket;
            # its viewers must connect again to the new one.
            await self._end_viewers(session_id, "reconnected")
            try:
                await previous.websocket.close()
            except Exception:
                pass
        self._students[session_id] = _Student(websocket=websocket, exam_id=exam_id)
        await _send(websocket, {"type": "live_state", "on": live_on})
        await self._broadcast_admins({"type": "presence", "session_id": session_id, "exam_id": exam_id, "online": True})

    async def remove_student(self, session_id: int, websocket: WebSocket) -> None:
        student = self._students.get(session_id)
        if student is None or student.websocket is not websocket:
            return  # already replaced by a newer connection
        await self._end_viewers(session_id, "offline")
        self._students.pop(session_id, None)
        self._rate.forget(f"student:{session_id}")
        await self._broadcast_admins(
            {"type": "presence", "session_id": session_id, "exam_id": student.exam_id, "online": False}
        )

    async def from_student(self, session_id: int, message: dict) -> None:
        student = self._students.get(session_id)
        if student is None or not isinstance(message, dict) or message_too_large(message):
            return
        if message.get("type") == "signal":
            viewer = message.get("to")
            admin = self._admins.get(viewer) if isinstance(viewer, str) else None
            if admin is not None and viewer in student.viewers:
                await _send(admin.websocket, {"type": "signal", "session_id": session_id, "data": message.get("data")})

    # -- admins -------------------------------------------------------------
    async def add_admin(self, admin_id: int, websocket: WebSocket) -> str:
        viewer = uuid.uuid4().hex
        self._admins[viewer] = _Admin(websocket=websocket, admin_id=admin_id)
        await _send(websocket, {"type": "hello", "viewer": viewer})
        return viewer

    async def remove_admin(self, viewer: str) -> None:
        admin = self._admins.pop(viewer, None)
        self._rate.forget(f"admin:{viewer}")
        if admin is None:
            return
        for session_id in list(admin.watching):
            student = self._students.get(session_id)
            if student is not None and viewer in student.viewers:
                student.viewers.discard(viewer)
                await _send(student.websocket, {"type": "viewer_leave", "viewer": viewer})

    async def watch(self, viewer: str, session_id: int, live_on_for_exam) -> str | None:
        """Starts a viewer on one student. `live_on_for_exam(exam_id)` says
        whether live view is ON for that exam. Returns an error reason, or
        None on success."""
        admin = self._admins.get(viewer)
        student = self._students.get(session_id)
        if admin is None:
            return "not_connected"
        if student is None:
            return "offline"
        if not (self.has_grant(session_id) or live_on_for_exam(student.exam_id)):
            return "live_view_off"
        if viewer in student.viewers:
            return None
        if len(student.viewers) >= MAX_VIEWERS_PER_STUDENT:
            return "too_many_viewers"
        if len(admin.watching) >= MAX_WATCHES_PER_ADMIN:
            return "too_many_streams"
        student.viewers.add(viewer)
        admin.watching.add(session_id)
        await _send(student.websocket, {"type": "viewer_join", "viewer": viewer})
        return None

    async def unwatch(self, viewer: str, session_id: int) -> None:
        admin = self._admins.get(viewer)
        if admin is not None:
            admin.watching.discard(session_id)
        student = self._students.get(session_id)
        if student is not None and viewer in student.viewers:
            student.viewers.discard(viewer)
            await _send(student.websocket, {"type": "viewer_leave", "viewer": viewer})

    async def from_admin(self, viewer: str, message: dict) -> None:
        """Relays a signal or quality change to a student this viewer watches."""
        if not isinstance(message, dict) or message_too_large(message):
            return
        session_id = message.get("session_id")
        student = self._students.get(session_id) if isinstance(session_id, int) else None
        if student is None or viewer not in student.viewers:
            return
        kind = message.get("type")
        if kind == "signal":
            await _send(student.websocket, {"type": "signal", "from": viewer, "data": message.get("data")})
        elif kind == "quality" and message.get("level") in QUALITY_LEVELS:
            await _send(student.websocket, {"type": "quality", "from": viewer, "level": message["level"]})
        elif kind == "screen" and isinstance(message.get("on"), bool):
            # Screen peek (screen-share exams): the student's browser adds or
            # removes a copy of the screen it is already sharing.
            await _send(student.websocket, {"type": "screen", "from": viewer, "on": message["on"]})

    # -- the live switch ----------------------------------------------------
    async def set_exam_live(self, exam_id: int, on: bool) -> None:
        """Tells every connected student of the exam; turning OFF also ends
        every viewer at once."""
        if on:
            self._live_exams.add(exam_id)
        else:
            self._live_exams.discard(exam_id)
        for session_id, student in list(self._students.items()):
            if student.exam_id != exam_id:
                continue
            # A candidate under a live check stays watchable for its reviewer.
            if not on and self.has_grant(session_id):
                continue
            if not on:
                await self._end_viewers(session_id, "live_view_off")
            await _send(student.websocket, {"type": "live_state", "on": on})
        if not on:
            await self._broadcast_admins({"type": "live_stopped", "exam_id": exam_id})

    # -- live checks (one candidate, from a violation review) -----------------
    def has_grant(self, session_id: int) -> bool:
        expiry = self._grants.get(session_id)
        return expiry is not None and expiry > time.monotonic()

    async def grant(self, session_id: int, seconds: float = LIVE_CHECK_SECONDS) -> bool:
        """Starts or renews a live check. Returns True when it is new."""
        new = not self.has_grant(session_id)
        self._grants[session_id] = time.monotonic() + seconds
        if new:
            student = self._students.get(session_id)
            if student is not None and student.exam_id not in self._live_exams:
                await _send(student.websocket, {"type": "live_state", "on": True})
        task = self._grant_tasks.get(session_id)
        if task is None or task.done():
            self._grant_tasks[session_id] = asyncio.create_task(self._expire_later(session_id))
        return new

    async def revoke(self, session_id: int) -> None:
        """Ends a live check now. Live view that is ON for the whole exam is
        not affected."""
        self._grants.pop(session_id, None)
        task = self._grant_tasks.pop(session_id, None)
        if task is not None and task is not asyncio.current_task():
            task.cancel()
        student = self._students.get(session_id)
        if student is not None and student.exam_id not in self._live_exams:
            await self._end_viewers(session_id, "live_check_ended")
            await _send(student.websocket, {"type": "live_state", "on": False})

    async def _expire_later(self, session_id: int) -> None:
        try:
            while True:
                expiry = self._grants.get(session_id)
                if expiry is None:
                    return
                remaining = expiry - time.monotonic()
                if remaining <= 0:
                    await self.revoke(session_id)
                    return
                await asyncio.sleep(remaining)
        except asyncio.CancelledError:
            pass

    # -- queries ------------------------------------------------------------
    def is_online(self, session_id: int) -> bool:
        return session_id in self._students

    def online_count(self, exam_id: int) -> int:
        return sum(1 for s in self._students.values() if s.exam_id == exam_id)

    def viewer_count(self, session_id: int) -> int:
        student = self._students.get(session_id)
        return len(student.viewers) if student else 0

    # -- internals ----------------------------------------------------------
    async def _end_viewers(self, session_id: int, reason: str) -> None:
        student = self._students.get(session_id)
        if student is None:
            return
        for viewer in list(student.viewers):
            admin = self._admins.get(viewer)
            if admin is not None:
                admin.watching.discard(session_id)
                await _send(admin.websocket, {"type": "watch_ended", "session_id": session_id, "reason": reason})
            await _send(student.websocket, {"type": "viewer_leave", "viewer": viewer})
        student.viewers.clear()

    async def _broadcast_admins(self, message: dict) -> None:
        for admin in list(self._admins.values()):
            await _send(admin.websocket, message)


live_relay = LiveRelay()

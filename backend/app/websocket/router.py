"""WebSocket routes for real-time alerts.

Two channels, deliberately separate:

* /ws/admin/alerts -- broadcasts monitoring events and enforcement actions
  to every connected administrator.
* /ws/student/sessions/{session_id} -- nudges ONE candidate that their own
  exam session changed, so an invigilator's pause or cancellation reaches
  them immediately. Carries no enforcement state; the client re-reads the
  session from the API (see app/websocket/session_manager.py).

Both authenticate from a token query parameter, since a browser cannot set
an Authorization header on a WebSocket handshake.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.websocket.authentication import (
    WebSocketAuthError,
    authenticate_admin_websocket,
    authenticate_student_session_websocket,
)
from app.websocket.manager import manager
from app.websocket.session_manager import session_manager
from app.websocket.live_relay import live_relay

router = APIRouter()


@router.websocket("/ws/admin/alerts")
async def admin_alerts(websocket: WebSocket, db: Session = Depends(get_db)) -> None:
    try:
        await authenticate_admin_websocket(websocket, db)
    except WebSocketAuthError as exc:
        await websocket.close(code=exc.code, reason=exc.reason)
        return

    await manager.connect(websocket)
    try:
        while True:
            # Blocks (no busy-waiting/polling) until the client sends a
            # message or disconnects. This channel is broadcast-only from
            # the server's side for now, so any inbound message is simply
            # discarded -- the receive is only here to detect disconnects.
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)


@router.websocket("/ws/student/sessions/{session_id}")
async def student_session_updates(
    websocket: WebSocket, session_id: int, db: Session = Depends(get_db)
) -> None:
    """Real-time nudges for one student's own exam session.

    Exists so an invigilator's pause or cancellation reaches the candidate
    immediately instead of on their next poll. The channel never carries
    enforcement state -- only "re-read your session" -- so the student
    client always applies enforcement from the authoritative API response
    (see app/websocket/session_manager.py).
    """
    try:
        await authenticate_student_session_websocket(websocket, session_id, db)
    except WebSocketAuthError as exc:
        await websocket.close(code=exc.code, reason=exc.reason)
        return

    await session_manager.connect(session_id, websocket)
    try:
        while True:
            # Server-to-client only; the receive exists purely to detect
            # disconnects, exactly as in the admin channel above.
            await websocket.receive_text()
    except WebSocketDisconnect:
        session_manager.disconnect(session_id, websocket)


# ---------------------------------------------------------------------------
# Optional live camera wall (app/websocket/live_relay.py). Only connection
# messages pass through here -- never video.
# ---------------------------------------------------------------------------


@router.websocket("/ws/live/student/{session_id}")
async def live_student(websocket: WebSocket, session_id: int, db: Session = Depends(get_db)) -> None:
    """A candidate's camera publisher, for exams that allow live view."""
    from app.db.models import Exam, ExamSession

    try:
        await authenticate_student_session_websocket(websocket, session_id, db)
    except WebSocketAuthError as exc:
        await websocket.close(code=exc.code, reason=exc.reason)
        return

    session_row = db.get(ExamSession, session_id)
    exam = db.get(Exam, session_row.exam_id) if session_row else None
    if exam is None or session_row.status != "in_progress" or not exam.allow_live_view:
        await websocket.close(code=1008, reason="Live view is not available for this session")
        return

    await websocket.accept()
    await live_relay.add_student(session_id, exam.id, websocket, bool(exam.live_view_on))
    try:
        while True:
            message = await websocket.receive_json()
            if not live_relay.allow_message(f"student:{session_id}"):
                continue
            await live_relay.from_student(session_id, message)
    except (WebSocketDisconnect, ValueError, RuntimeError):
        pass
    finally:
        await live_relay.remove_student(session_id, websocket)


@router.websocket("/ws/live/admin")
async def live_admin(websocket: WebSocket, db: Session = Depends(get_db)) -> None:
    """An admin's viewer connection for the live camera wall."""
    from app.db.models import Exam

    try:
        admin = await authenticate_admin_websocket(websocket, db)
    except WebSocketAuthError as exc:
        await websocket.close(code=exc.code, reason=exc.reason)
        return

    def live_on_for_exam(exam_id: int) -> bool:
        # End this long-lived socket's transaction first: under MySQL's
        # REPEATABLE READ it would otherwise keep seeing the switch as it
        # was when the socket opened.
        db.rollback()
        exam = db.get(Exam, exam_id)
        return bool(exam and exam.allow_live_view and exam.live_view_on)

    await websocket.accept()
    viewer = await live_relay.add_admin(admin.id, websocket)
    try:
        while True:
            message = await websocket.receive_json()
            if not isinstance(message, dict) or not live_relay.allow_message(f"admin:{viewer}"):
                continue
            kind = message.get("type")
            session_id = message.get("session_id")
            if kind == "watch" and isinstance(session_id, int):
                reason = await live_relay.watch(viewer, session_id, live_on_for_exam)
                if reason:
                    await websocket.send_json({"type": "error", "session_id": session_id, "reason": reason})
            elif kind == "unwatch" and isinstance(session_id, int):
                await live_relay.unwatch(viewer, session_id)
            else:
                await live_relay.from_admin(viewer, message)
    except (WebSocketDisconnect, ValueError, RuntimeError):
        pass
    finally:
        await live_relay.remove_admin(viewer)

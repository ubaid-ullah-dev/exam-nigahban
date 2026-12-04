"""Optional live camera wall (Phase L1): exam setting, live switch,
candidates, audit and the connection relay. No video passes the server."""

from datetime import datetime

import pytest
from fastapi import WebSocketDisconnect

from app.db.models import Exam, ExamSession, LiveViewAction
from app.websocket.live_relay import MAX_VIEWERS_PER_STUDENT, LiveRelay, live_relay


def _token(client, username, password):
    return client.post("/api/auth/login", json={"username": username, "password": password}).json()["access_token"]


def _headers(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(autouse=True)
def _fresh_relay():
    # The relay is process-wide; every test starts from an empty one.
    live_relay._students.clear()
    live_relay._admins.clear()
    yield
    live_relay._students.clear()
    live_relay._admins.clear()


@pytest.fixture
def live_exam(db_session):
    row = Exam(title="Live Exam", duration_minutes=60, status="active", allow_live_view=True)
    db_session.add(row)
    db_session.commit()
    db_session.refresh(row)
    return row


@pytest.fixture
def live_session(db_session, student_profile, live_exam):
    row = ExamSession(
        student_id=student_profile.id, exam_id=live_exam.id, started_at=datetime.utcnow(), status="in_progress"
    )
    db_session.add(row)
    db_session.commit()
    db_session.refresh(row)
    return row


# ---------------------------------------------------------------------------
# Exam setting and switch
# ---------------------------------------------------------------------------


def test_allow_live_view_defaults_off_and_is_saved(client, admin_user):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    exam = client.post("/api/exams", json={"title": "E", "duration_minutes": 10}, headers=admin).json()
    assert exam["allow_live_view"] is False
    assert exam["live_view_on"] is False
    updated = client.put(
        f"/api/exams/{exam['id']}", json={"title": "E", "duration_minutes": 10, "allow_live_view": True}, headers=admin
    ).json()
    assert updated["allow_live_view"] is True


def test_live_view_cannot_start_without_student_notice(client, db_session, admin_user):
    exam = Exam(title="No notice", duration_minutes=30, status="active", allow_live_view=False)
    db_session.add(exam)
    db_session.commit()
    admin = _headers(_token(client, "admin1", "adminpass123"))
    response = client.post(f"/api/live/exams/{exam.id}/start", headers=admin)
    assert response.status_code == 409


def test_start_and_stop_are_recorded_in_the_audit(client, db_session, admin_user, live_exam):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    assert client.post(f"/api/live/exams/{live_exam.id}/start", headers=admin).json()["live_view_on"] is True
    assert client.post(f"/api/live/exams/{live_exam.id}/stop", headers=admin).json()["live_view_on"] is False
    actions = [a.action for a in db_session.query(LiveViewAction).order_by(LiveViewAction.id)]
    assert actions == ["STARTED", "STOPPED"]
    audit = client.get("/api/live/audit", headers=admin).json()
    assert [entry["action"] for entry in audit] == ["STOPPED", "STARTED"]
    assert audit[0]["admin"] == "admin1"


def test_students_cannot_use_live_endpoints(client, student_user, student_profile, live_exam):
    student = _headers(_token(client, "student1", "studentpass123"))
    assert client.post(f"/api/live/exams/{live_exam.id}/start", headers=student).status_code == 403
    assert client.get("/api/live/exams", headers=student).status_code == 403


def test_live_exams_and_candidates_are_listed(client, admin_user, live_session, live_exam):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    exams = client.get("/api/live/exams", headers=admin).json()
    assert exams[0]["id"] == live_exam.id
    assert exams[0]["in_progress_count"] == 1
    candidates = client.get(f"/api/live/exams/{live_exam.id}/candidates", headers=admin).json()
    assert candidates[0]["session_id"] == live_session.id
    assert candidates[0]["online"] is False
    assert candidates[0]["pending_violations"] == 0


def test_candidates_carry_a_session_summary(client, db_session, admin_user, live_session, live_exam):
    from datetime import timedelta

    from app.db.models import MonitoringEvent

    now = datetime.utcnow()
    for minutes, event_type, status in (
        (3, "GAZE_DOWN", "PENDING_REVIEW"),
        (2, "GAZE_DOWN", "CONFIRMED"),
        (1, "MOBILE_PHONE", "PENDING_REVIEW"),
    ):
        db_session.add(
            MonitoringEvent(
                session_id=live_session.id,
                event_type=event_type,
                confidence=1.0,
                duration_seconds=4.0,
                occurrences=1,
                severity="high" if event_type == "MOBILE_PHONE" else "medium",
                status=status,
                detected_at=now - timedelta(minutes=minutes),
            )
        )
    db_session.commit()

    admin = _headers(_token(client, "admin1", "adminpass123"))
    candidate = client.get(f"/api/live/exams/{live_exam.id}/candidates", headers=admin).json()[0]
    assert candidate["total_violations"] == 3
    assert candidate["pending_violations"] == 2
    assert candidate["violations_by_type"] == {"GAZE_DOWN": 2, "MOBILE_PHONE": 1}
    assert [v["event_type"] for v in candidate["recent_violations"]] == ["MOBILE_PHONE", "GAZE_DOWN", "GAZE_DOWN"]
    assert candidate["paused_until"] is None
    assert candidate["identity"] is None  # exam has no identity check
    assert candidate["answered"] == 0 and candidate["question_count"] == 0
    assert candidate["ends_at"].startswith(str((live_session.started_at + timedelta(minutes=60)).date()))


def test_peek_is_recorded_only_while_live(client, db_session, admin_user, live_session, live_exam):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    assert client.post(f"/api/live/sessions/{live_session.id}/peek", headers=admin).status_code == 409
    client.post(f"/api/live/exams/{live_exam.id}/start", headers=admin)
    assert client.post(f"/api/live/sessions/{live_session.id}/peek", headers=admin).status_code == 204
    peek = db_session.query(LiveViewAction).filter_by(action="PEEKED").one()
    assert peek.session_id == live_session.id


def test_screen_peek_is_recorded_for_screen_share_exams_only(client, db_session, admin_user, live_session, live_exam):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    live_exam.require_screen_share = False
    db_session.commit()
    client.post(f"/api/live/exams/{live_exam.id}/start", headers=admin)
    assert client.post(f"/api/live/sessions/{live_session.id}/peek?target=screen", headers=admin).status_code == 409
    live_exam.require_screen_share = True
    db_session.commit()
    assert client.post(f"/api/live/sessions/{live_session.id}/peek?target=screen", headers=admin).status_code == 204
    assert db_session.query(LiveViewAction).filter_by(action="SCREEN_PEEKED").count() == 1


@pytest.mark.anyio
async def test_relay_passes_screen_requests_to_a_watched_student():
    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=True)
    viewer = await relay.add_admin(2, _FakeSocket())
    await relay.from_admin(viewer, {"type": "screen", "session_id": 1, "on": True})
    assert not any(m.get("type") == "screen" for m in student.sent)  # not watching yet
    await relay.watch(viewer, 1, lambda _exam: True)
    await relay.from_admin(viewer, {"type": "screen", "session_id": 1, "on": True})
    assert student.sent[-1] == {"type": "screen", "from": viewer, "on": True}
    await relay.from_admin(viewer, {"type": "screen", "session_id": 1, "on": "yes"})
    assert student.sent[-1] == {"type": "screen", "from": viewer, "on": True}


def test_withdrawing_the_permission_turns_live_view_off(client, db_session, admin_user, live_exam):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    client.post(f"/api/live/exams/{live_exam.id}/start", headers=admin)
    client.put(
        f"/api/exams/{live_exam.id}",
        json={"title": "Live Exam", "duration_minutes": 60, "allow_live_view": False},
        headers=admin,
    )
    db_session.expire_all()
    assert db_session.get(Exam, live_exam.id).live_view_on is False


# ---------------------------------------------------------------------------
# Sockets: end to end through the relay
# ---------------------------------------------------------------------------


def test_student_socket_rejected_when_exam_does_not_allow_live_view(client, db_session, student_user, live_session, live_exam):
    live_exam.allow_live_view = False
    db_session.commit()
    token = _token(client, "student1", "studentpass123")
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(f"/ws/live/student/{live_session.id}?token={token}") as ws:
            ws.receive_json()


def test_full_relay_flow(client, admin_user, student_user, live_session, live_exam):
    admin_token = _token(client, "admin1", "adminpass123")
    student_token = _token(client, "student1", "studentpass123")

    with client.websocket_connect(f"/ws/live/admin?token={admin_token}") as admin_ws:
        viewer = admin_ws.receive_json()["viewer"]

        with client.websocket_connect(f"/ws/live/student/{live_session.id}?token={student_token}") as student_ws:
            assert student_ws.receive_json() == {"type": "live_state", "on": False}
            presence = admin_ws.receive_json()
            assert presence == {"type": "presence", "session_id": live_session.id, "exam_id": live_exam.id, "online": True}

            # Live view off: watching is refused.
            admin_ws.send_json({"type": "watch", "session_id": live_session.id})
            assert admin_ws.receive_json()["reason"] == "live_view_off"

            # Admin turns it on; the student is told.
            client.post(f"/api/live/exams/{live_exam.id}/start", headers=_headers(admin_token))
            assert student_ws.receive_json() == {"type": "live_state", "on": True}

            admin_ws.send_json({"type": "watch", "session_id": live_session.id})
            assert student_ws.receive_json() == {"type": "viewer_join", "viewer": viewer}

            # Connection messages pass both ways.
            student_ws.send_json({"type": "signal", "to": viewer, "data": {"sdp": "offer"}})
            assert admin_ws.receive_json() == {"type": "signal", "session_id": live_session.id, "data": {"sdp": "offer"}}
            admin_ws.send_json({"type": "signal", "session_id": live_session.id, "data": {"sdp": "answer"}})
            assert student_ws.receive_json() == {"type": "signal", "from": viewer, "data": {"sdp": "answer"}}
            admin_ws.send_json({"type": "quality", "session_id": live_session.id, "level": "peek"})
            assert student_ws.receive_json() == {"type": "quality", "from": viewer, "level": "peek"}

            # Turning it off ends the stream on both sides at once.
            client.post(f"/api/live/exams/{live_exam.id}/stop", headers=_headers(admin_token))
            assert admin_ws.receive_json() == {"type": "watch_ended", "session_id": live_session.id, "reason": "live_view_off"}
            assert student_ws.receive_json() == {"type": "viewer_leave", "viewer": viewer}
            assert student_ws.receive_json() == {"type": "live_state", "on": False}
            assert admin_ws.receive_json() == {"type": "live_stopped", "exam_id": live_exam.id}

        # The student left: admins see them go offline.
        assert admin_ws.receive_json()["online"] is False


# ---------------------------------------------------------------------------
# Relay rules (unit level)
# ---------------------------------------------------------------------------


class _FakeSocket:
    def __init__(self):
        self.sent = []

    async def send_json(self, message):
        self.sent.append(message)

    async def close(self):
        pass


@pytest.mark.anyio
async def test_relay_limits_viewers_per_student():
    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=True)
    viewers = [await relay.add_admin(i, _FakeSocket()) for i in range(MAX_VIEWERS_PER_STUDENT + 1)]
    results = [await relay.watch(v, 1, lambda _exam: True) for v in viewers]
    assert results[:MAX_VIEWERS_PER_STUDENT] == [None] * MAX_VIEWERS_PER_STUDENT
    assert results[-1] == "too_many_viewers"


@pytest.mark.anyio
async def test_relay_only_passes_signals_between_paired_viewers():
    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=True)
    stranger_socket = _FakeSocket()
    stranger = await relay.add_admin(2, stranger_socket)
    # Not watching: the stranger's signal never reaches the student...
    await relay.from_admin(stranger, {"type": "signal", "session_id": 1, "data": {}})
    assert not any(m.get("type") == "signal" for m in student.sent)
    # ...and the student cannot signal the stranger either.
    await relay.from_student(1, {"type": "signal", "to": stranger, "data": {}})
    assert not any(m.get("type") == "signal" for m in stranger_socket.sent)


@pytest.mark.anyio
async def test_relay_drops_oversized_messages():
    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=True)
    admin_socket = _FakeSocket()
    viewer = await relay.add_admin(2, admin_socket)
    await relay.watch(viewer, 1, lambda _exam: True)
    await relay.from_student(1, {"type": "signal", "to": viewer, "data": "x" * 100_000})
    assert not any(m.get("type") == "signal" for m in admin_socket.sent)


@pytest.mark.anyio
async def test_admin_leaving_tells_the_student():
    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=True)
    viewer = await relay.add_admin(2, _FakeSocket())
    await relay.watch(viewer, 1, lambda _exam: True)
    await relay.remove_admin(viewer)
    assert student.sent[-1] == {"type": "viewer_leave", "viewer": viewer}
    assert relay.viewer_count(1) == 0


# ---------------------------------------------------------------------------
# Live check: one candidate, from a violation review (Phase 2)
# ---------------------------------------------------------------------------


def test_live_check_needs_an_exam_that_allows_live_view(client, db_session, admin_user, live_session, live_exam):
    live_exam.allow_live_view = False
    db_session.commit()
    admin = _headers(_token(client, "admin1", "adminpass123"))
    assert client.post(f"/api/live/sessions/{live_session.id}/check", headers=admin).status_code == 409


def test_live_check_refused_for_an_ended_session(client, db_session, admin_user, live_session):
    live_session.status = "submitted"
    db_session.commit()
    admin = _headers(_token(client, "admin1", "adminpass123"))
    assert client.post(f"/api/live/sessions/{live_session.id}/check", headers=admin).status_code == 409


def test_live_check_is_audited_once_and_renewable(client, db_session, admin_user, live_session):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    first = client.post(f"/api/live/sessions/{live_session.id}/check", headers=admin)
    assert first.status_code == 200
    assert first.json()["expires_in"] == 120
    assert client.post(f"/api/live/sessions/{live_session.id}/check", headers=admin).status_code == 200
    assert db_session.query(LiveViewAction).filter_by(action="LIVE_CHECK").count() == 1
    assert client.delete(f"/api/live/sessions/{live_session.id}/check", headers=admin).status_code == 204


def test_session_summary_for_the_review_panel(client, admin_user, live_session):
    admin = _headers(_token(client, "admin1", "adminpass123"))
    body = client.get(f"/api/live/sessions/{live_session.id}/summary", headers=admin).json()
    assert body["session_id"] == live_session.id
    assert body["total_violations"] == 0


def test_live_check_flow_with_live_view_off(client, admin_user, student_user, live_session, live_exam):
    admin_token = _token(client, "admin1", "adminpass123")
    student_token = _token(client, "student1", "studentpass123")
    with client.websocket_connect(f"/ws/live/admin?token={admin_token}") as admin_ws:
        viewer = admin_ws.receive_json()["viewer"]
        with client.websocket_connect(f"/ws/live/student/{live_session.id}?token={student_token}") as student_ws:
            assert student_ws.receive_json() == {"type": "live_state", "on": False}
            admin_ws.receive_json()  # presence

            # Live view is off for the exam, but a live check opens this one candidate.
            client.post(f"/api/live/sessions/{live_session.id}/check", headers=_headers(admin_token))
            assert student_ws.receive_json() == {"type": "live_state", "on": True}
            admin_ws.send_json({"type": "watch", "session_id": live_session.id})
            assert student_ws.receive_json() == {"type": "viewer_join", "viewer": viewer}

            # Ending the check ends the stream and the student's badge.
            client.delete(f"/api/live/sessions/{live_session.id}/check", headers=_headers(admin_token))
            assert admin_ws.receive_json() == {"type": "watch_ended", "session_id": live_session.id, "reason": "live_check_ended"}
            assert student_ws.receive_json() == {"type": "viewer_leave", "viewer": viewer}
            assert student_ws.receive_json() == {"type": "live_state", "on": False}


@pytest.mark.anyio
async def test_live_check_ends_by_itself():
    import asyncio

    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=False)
    viewer = await relay.add_admin(2, _FakeSocket())
    await relay.grant(1, seconds=0.05)
    assert student.sent[-1] == {"type": "live_state", "on": True}
    assert await relay.watch(viewer, 1, lambda _exam: False) is None
    await asyncio.sleep(0.15)
    assert relay.has_grant(1) is False
    assert student.sent[-1] == {"type": "live_state", "on": False}
    assert relay.viewer_count(1) == 0


@pytest.mark.anyio
async def test_a_live_check_survives_the_wall_being_turned_off():
    relay = LiveRelay()
    student = _FakeSocket()
    await relay.add_student(1, 10, student, live_on=True)
    viewer = await relay.add_admin(2, _FakeSocket())
    await relay.grant(1)
    await relay.watch(viewer, 1, lambda _exam: True)
    await relay.set_exam_live(10, False)
    assert relay.viewer_count(1) == 1  # the reviewer keeps watching
    await relay.revoke(1)
    assert relay.viewer_count(1) == 0

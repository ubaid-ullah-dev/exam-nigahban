"""Eye-gaze event clips: upload, admin view, delete on Ignore, expiry."""

from datetime import datetime, timedelta

from app.db.models import EventClip, MonitoringEvent
from app.services.event_clips import detect_clip_content_type, purge_expired_unreviewed_clips

WEBM = b"\x1a\x45\xdf\xa3" + b"\x00" * 2000
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 2000


def _auth_headers(client, username, password):
    token = client.post("/api/auth/login", json={"username": username, "password": password}).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _gaze_event(client, monitor_eye_gaze=True, event_type="GAZE_DOWN"):
    admin = _auth_headers(client, "admin1", "adminpass123")
    exam = client.post(
        "/api/exams",
        json={"title": "Clip Exam", "duration_minutes": 30, "require_screen_share": False, "monitor_eye_gaze": True},
        headers=admin,
    ).json()
    client.patch(f"/api/exams/{exam['id']}/status", json={"status": "active"}, headers=admin)
    student = _auth_headers(client, "student1", "studentpass123")
    session = client.post(f"/api/student/exams/{exam['id']}/start", headers=student).json()
    payload = {
        "session_id": session["id"],
        "event_type": event_type,
        "severity": "medium",
        "confidence": 1.0,
        "duration_seconds": 4.5 if event_type.startswith("GAZE") else 2.5,
        "occurrences": 2,
    }
    event = client.post("/api/monitoring/events", json=payload, headers=student).json()
    if not monitor_eye_gaze:
        client.put(
            f"/api/exams/{exam['id']}",
            json={"title": "Clip Exam", "duration_minutes": 30, "monitor_eye_gaze": False},
            headers=admin,
        )
    return event, student, admin


def _upload(client, event_id, headers, data=WEBM, duration_ms=10000):
    return client.post(
        f"/api/monitoring/events/{event_id}/clip",
        files={"clip": ("clip.webm", data, "video/webm")},
        data={"duration_ms": str(duration_ms)},
        headers=headers,
    )


def test_detects_clip_formats():
    assert detect_clip_content_type(WEBM) == "video/webm"
    assert detect_clip_content_type(MP4) == "video/mp4"
    assert detect_clip_content_type(b"\xff\xd8\xff not a video") is None


def test_student_uploads_clip_and_admin_plays_it(client, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    response = _upload(client, event["id"], student)
    assert response.status_code == 201
    assert response.json()["duration_ms"] == 10000

    clip = client.get(f"/api/monitoring/events/{event['id']}/clip", headers=admin)
    assert clip.status_code == 200
    assert clip.headers["content-type"] == "video/webm"
    assert clip.content == WEBM


def test_only_one_clip_per_event(client, admin_user, student_user, student_profile):
    event, student, _ = _gaze_event(client)
    assert _upload(client, event["id"], student).status_code == 201
    assert _upload(client, event["id"], student).status_code == 409


def test_clip_rejected_for_non_gaze_event(client, admin_user, student_user, student_profile):
    event, student, _ = _gaze_event(client, event_type="HEAD_DOWN")
    assert _upload(client, event["id"], student).status_code == 422


def test_clip_rejected_when_not_a_video(client, admin_user, student_user, student_profile):
    event, student, _ = _gaze_event(client)
    assert _upload(client, event["id"], student, data=b"\xff\xd8\xff" + b"0" * 100).status_code == 422


def test_students_cannot_view_clips(client, admin_user, student_user, student_profile):
    event, student, _ = _gaze_event(client)
    _upload(client, event["id"], student)
    assert client.get(f"/api/monitoring/events/{event['id']}/clip", headers=student).status_code == 403


def test_ignoring_the_event_deletes_its_clip(client, db_session, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    _upload(client, event["id"], student)
    review = client.post(f"/api/monitoring/events/{event['id']}/review", json={"action": "IGNORED"}, headers=admin)
    assert review.status_code == 200
    assert db_session.query(EventClip).filter_by(event_id=event["id"]).count() == 0
    assert client.get(f"/api/monitoring/events/{event['id']}/clip", headers=admin).status_code == 404


def test_bulk_ignore_deletes_clips(client, db_session, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    _upload(client, event["id"], student)
    response = client.post(
        "/api/monitoring/events/bulk-review",
        json={"event_ids": [event["id"]], "action": "IGNORED"},
        headers=admin,
    )
    assert response.status_code == 200
    assert db_session.query(EventClip).filter_by(event_id=event["id"]).count() == 0


def test_confirming_the_event_keeps_its_clip(client, db_session, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    _upload(client, event["id"], student)
    client.post(f"/api/monitoring/events/{event['id']}/review", json={"action": "CONFIRMED"}, headers=admin)
    assert db_session.query(EventClip).filter_by(event_id=event["id"]).count() == 1
    assert client.get(f"/api/monitoring/events/{event['id']}/clip", headers=admin).status_code == 200


def test_clip_not_accepted_after_the_event_was_ignored(client, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    client.post(f"/api/monitoring/events/{event['id']}/review", json={"action": "IGNORED"}, headers=admin)
    assert _upload(client, event["id"], student).status_code == 409


def test_expired_unreviewed_clips_are_purged(client, db_session, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    _upload(client, event["id"], student)
    row = db_session.query(EventClip).filter_by(event_id=event["id"]).one()

    assert purge_expired_unreviewed_clips(db_session) == 0
    assert purge_expired_unreviewed_clips(db_session, now=row.captured_at + timedelta(days=31)) == 1
    assert db_session.query(EventClip).count() == 0


def test_confirmed_clips_are_never_purged(client, db_session, admin_user, student_user, student_profile):
    event, student, admin = _gaze_event(client)
    _upload(client, event["id"], student)
    client.post(f"/api/monitoring/events/{event['id']}/review", json={"action": "CONFIRMED"}, headers=admin)
    assert purge_expired_unreviewed_clips(db_session, now=datetime.utcnow() + timedelta(days=365)) == 0
    assert db_session.query(MonitoringEvent).get(event["id"]).status == "CONFIRMED"

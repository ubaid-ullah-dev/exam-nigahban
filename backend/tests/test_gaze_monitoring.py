"""Eye-gaze events (GAZE_DOWN / GAZE_LEFT / GAZE_RIGHT).

Accepted only for exams with monitor_eye_gaze on, validated against their
own monitoring rules, and leave every other event type unchanged.
"""

import pytest


def _auth_headers(client, username: str, password: str) -> dict:
    response = client.post("/api/auth/login", json={"username": username, "password": password})
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def _start_session(client, monitor_eye_gaze: bool):
    admin_headers = _auth_headers(client, "admin1", "adminpass123")
    exam = client.post(
        "/api/exams",
        json={
            "title": "Gaze Exam",
            "duration_minutes": 30,
            "require_screen_share": False,
            "monitor_eye_gaze": monitor_eye_gaze,
        },
        headers=admin_headers,
    ).json()
    client.patch(f"/api/exams/{exam['id']}/status", json={"status": "active"}, headers=admin_headers)
    student_headers = _auth_headers(client, "student1", "studentpass123")
    session = client.post(f"/api/student/exams/{exam['id']}/start", headers=student_headers).json()
    return exam, session, student_headers


def _gaze_payload(session_id, **overrides):
    payload = {
        "session_id": session_id,
        "event_type": "GAZE_DOWN",
        "severity": "medium",
        "confidence": 1.0,
        "duration_seconds": 4.6,
        "occurrences": 3,
    }
    payload.update(overrides)
    return payload


@pytest.mark.parametrize("event_type", ["GAZE_DOWN", "GAZE_LEFT", "GAZE_RIGHT"])
def test_gaze_event_accepted_when_exam_monitors_eye_gaze(
    client, admin_user, student_user, student_profile, event_type
):
    _, session, headers = _start_session(client, monitor_eye_gaze=True)
    response = client.post(
        "/api/monitoring/events", json=_gaze_payload(session["id"], event_type=event_type), headers=headers
    )
    assert response.status_code == 201
    body = response.json()
    assert body["event_type"] == event_type
    assert body["severity"] == "medium"
    assert body["status"] == "PENDING_REVIEW"


def test_gaze_event_rejected_when_exam_does_not_monitor_eye_gaze(
    client, admin_user, student_user, student_profile
):
    _, session, headers = _start_session(client, monitor_eye_gaze=False)
    response = client.post("/api/monitoring/events", json=_gaze_payload(session["id"]), headers=headers)
    assert response.status_code == 422
    assert "not enabled" in response.json()["detail"]


def test_gaze_event_below_minimum_duration_rejected(client, admin_user, student_user, student_profile):
    _, session, headers = _start_session(client, monitor_eye_gaze=True)
    response = client.post(
        "/api/monitoring/events", json=_gaze_payload(session["id"], duration_seconds=1.0), headers=headers
    )
    assert response.status_code == 422


def test_other_events_unaffected_when_gaze_is_off(client, admin_user, student_user, student_profile):
    _, session, headers = _start_session(client, monitor_eye_gaze=False)
    response = client.post(
        "/api/monitoring/events",
        json=_gaze_payload(session["id"], event_type="HEAD_DOWN", duration_seconds=2.4, occurrences=2),
        headers=headers,
    )
    assert response.status_code == 201


def test_monitor_eye_gaze_is_saved_and_shown_to_students(client, admin_user, student_user, student_profile):
    exam, _, headers = _start_session(client, monitor_eye_gaze=True)
    admin_headers = _auth_headers(client, "admin1", "adminpass123")
    assert client.get(f"/api/exams/{exam['id']}", headers=admin_headers).json()["monitor_eye_gaze"] is True
    student_view = client.get(f"/api/student/exams/{exam['id']}", headers=headers).json()
    assert student_view["monitor_eye_gaze"] is True


def test_monitor_eye_gaze_defaults_off(client, admin_user):
    admin_headers = _auth_headers(client, "admin1", "adminpass123")
    exam = client.post("/api/exams", json={"title": "Plain", "duration_minutes": 10}, headers=admin_headers).json()
    assert exam["monitor_eye_gaze"] is False

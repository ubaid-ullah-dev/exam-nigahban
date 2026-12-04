"""Face identity check: enrolment, the pre-exam check and the exam-start gate.

The API tests replace the face model with a deterministic stand-in so they
never need real photos of people: each fake JPEG carries a marker that
decides the "face" in it. The real models are exercised separately below.
"""

import base64
from datetime import datetime, timedelta

import numpy as np
import pytest

from app.models.face_identity import IdentityCheck, StudentFaceProfile
from app.services import face_verification as fv
from app.services import live_photo

JPEG = b"\xff\xd8\xff"
PERSON_A = np.eye(1, 128, 0, dtype=np.float32)
PERSON_B = np.eye(1, 128, 1, dtype=np.float32)
# cos = 0.38 with PERSON_A: between the retry and match thresholds.
CLOSE_TO_A = (0.38 * PERSON_A + np.sqrt(1 - 0.38**2) * PERSON_B).astype(np.float32)


def _img(marker: str) -> str:
    return base64.b64encode(JPEG + marker.encode() + b"\x00" * 64).decode()


@pytest.fixture(autouse=True)
def fresh_live_photos(monkeypatch):
    monkeypatch.setattr(live_photo, "live_photos", live_photo.LivePhotoStore())
    from app.api.routes import face_identity

    monkeypatch.setattr(face_identity, "live_photos", live_photo.live_photos)


@pytest.fixture(autouse=True)
def fake_face_model(monkeypatch):
    def decode_image(data: bytes):
        return data

    def analyse(image, *, enrolment=False, require_frontal=True):
        if b"NOFACE" in image:
            raise fv.FaceImageError("No face was found. Face the camera in good light.")
        if b"TWOFACES" in image:
            raise fv.FaceImageError("More than one face was found. Only the student should be in view.")
        emb = PERSON_B if b"PERSON_B" in image else CLOSE_TO_A if b"CLOSE" in image else PERSON_A
        # Head turn: TURN_L / TURN_R markers; FLAT is a "turn" that did not happen.
        yaw = 0.3 if b"TURN_L" in image else -0.3 if b"TURN_R" in image else 0.01
        return fv.FaceAnalysis(emb.copy(), 200, 100.0, 120.0, 0.8, yaw)

    monkeypatch.setattr(fv, "decode_image", decode_image)
    monkeypatch.setattr(fv, "analyse", analyse)


def _headers(client, username, password):
    token = client.post("/api/auth/login", json={"username": username, "password": password}).json()[
        "access_token"
    ]
    return {"Authorization": f"Bearer {token}"}


def _admin(client):
    return _headers(client, "admin1", "adminpass123")


def _student(client):
    return _headers(client, "student1", "studentpass123")


def _exam(client, admin, require_identity_check=True):
    exam = client.post(
        "/api/exams",
        json={
            "title": "ID Exam",
            "duration_minutes": 30,
            "require_screen_share": False,
            "require_identity_check": require_identity_check,
        },
        headers=admin,
    ).json()
    client.patch(f"/api/exams/{exam['id']}/status", json={"status": "active"}, headers=admin)
    return exam


def _enrol(client, admin, student_profile, marker="PERSON_A"):
    return client.put(
        f"/api/users/students/{student_profile.id}/face-photo",
        json={"image_base64": _img(marker)},
        headers=admin,
    )


def _challenge(client, student, exam_id):
    return client.get(f"/api/student/exams/{exam_id}/identity-challenge", headers=student).json()


def _check(client, student, exam_id, markers, turns=("TURN_L", "TURN_R"), consent=True, challenge=None):
    """Centre frames from `markers`, plus the two head turns the challenge asks
    for. The turns show the same person as the first centre frame."""
    ch = challenge or _challenge(client, student, exam_id)
    person = markers[0] if markers[0].startswith("PERSON") else "PERSON_A"
    turn_marker = {"left": turns[0], "right": turns[1]}
    frames = [{"step": "center", "image": _img(m)} for m in markers]
    for step in ch.get("steps", []):
        frames.append({"step": step, "image": _img(f"{person} {turn_marker[step]}")})
    return client.post(
        f"/api/student/exams/{exam_id}/identity-check",
        json={"challenge": ch.get("token", "x"), "consent": consent, "frames": frames},
        headers=student,
    )


# --- Exam setting -------------------------------------------------------------


def test_identity_check_is_off_by_default_and_can_be_enabled(client, admin_user):
    admin = _admin(client)
    exam = client.post("/api/exams", json={"title": "Plain", "duration_minutes": 10}, headers=admin).json()
    assert exam["require_identity_check"] is False
    updated = client.put(
        f"/api/exams/{exam['id']}",
        json={"title": "Plain", "duration_minutes": 10, "require_identity_check": True},
        headers=admin,
    ).json()
    assert updated["require_identity_check"] is True


def test_student_sees_the_identity_requirement(client, admin_user, student_user, student_profile):
    exam = _exam(client, _admin(client))
    detail = client.get(f"/api/student/exams/{exam['id']}", headers=_student(client)).json()
    assert detail["require_identity_check"] is True


# --- Enrolment ----------------------------------------------------------------


def test_admin_enrols_a_photo_and_the_roster_shows_it(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    response = _enrol(client, admin, student_profile)
    assert response.status_code == 200, response.text
    assert response.json()["enrolled"] is True

    status_ = client.get(f"/api/users/students/{student_profile.id}/face-photo/status", headers=admin).json()
    assert status_["enrolled"] is True
    roster = client.get("/api/users/students", headers=admin).json()["items"]
    assert roster[0]["face_enrolled"] is True

    profile = db_session.query(StudentFaceProfile).one()
    # The signature is stored encrypted, never as raw numbers.
    assert PERSON_A.tobytes() not in profile.embedding_encrypted
    assert np.allclose(fv.decrypt_embedding(profile.embedding_encrypted), PERSON_A)


def test_enrolment_rejects_unusable_photos(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    for marker, expected in (("NOFACE", "No face"), ("TWOFACES", "More than one face")):
        response = _enrol(client, admin, student_profile, marker)
        assert response.status_code == 422
        assert expected in response.json()["detail"]
    not_jpeg = client.put(
        f"/api/users/students/{student_profile.id}/face-photo",
        json={"image_base64": base64.b64encode(b"\x89PNG....").decode()},
        headers=admin,
    )
    assert not_jpeg.status_code == 422


def test_admin_can_view_and_delete_the_photo(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    _enrol(client, admin, student_profile)
    photo = client.get(f"/api/users/students/{student_profile.id}/face-photo", headers=admin)
    assert photo.status_code == 200
    assert photo.headers["content-type"] == "image/jpeg"
    assert client.delete(f"/api/users/students/{student_profile.id}/face-photo", headers=admin).status_code == 204
    assert db_session.query(StudentFaceProfile).count() == 0


def test_students_cannot_use_admin_photo_endpoints(client, admin_user, student_user, student_profile):
    student = _student(client)
    assert _enrol(client, student, student_profile).status_code == 403
    assert client.get(f"/api/users/students/{student_profile.id}/face-photo", headers=student).status_code == 403


# --- The check ----------------------------------------------------------------


def test_matching_face_is_verified_and_score_is_not_revealed(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    response = _check(client, _student(client), exam["id"], ["PERSON_A"] * 3)
    body = response.json()
    assert response.status_code == 200, response.text
    assert body["result"] == "verified"
    assert body["verified_until"] is not None
    assert "score" not in body
    row = db_session.query(IdentityCheck).one()
    assert row.result == "verified" and row.score > 0.99 and row.frames_used == 5  # 3 straight + 2 turns


def test_different_face_is_not_verified(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    body = _check(client, _student(client), exam["id"], ["PERSON_B"] * 3).json()
    assert body["result"] == "not_verified"
    assert body["verified_until"] is None


def test_borderline_face_is_asked_to_retry(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    assert _check(client, _student(client), exam["id"], ["CLOSE"] * 3).json()["result"] == "retry"


def test_median_of_frames_decides(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    # One bad frame among good ones must not decide the result.
    body = _check(client, _student(client), exam["id"], ["PERSON_A", "PERSON_B", "PERSON_A"]).json()
    assert body["result"] == "verified"


def test_unusable_frames_ask_to_retry_with_the_reason(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    body = _check(client, _student(client), exam["id"], ["NOFACE", "NOFACE"]).json()
    assert body["result"] == "retry"
    assert "No face" in body["message"]


def test_student_without_a_photo_is_told_to_ask_the_invigilator(client, admin_user, student_user, student_profile):
    exam = _exam(client, _admin(client))
    body = _check(client, _student(client), exam["id"], ["PERSON_A"]).json()
    assert body["result"] == "not_enrolled"
    assert "invigilator" in body["message"]


def test_attempts_are_limited(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    for _ in range(10):
        _check(client, student, exam["id"], ["PERSON_B"])
    assert _check(client, student, exam["id"], ["PERSON_A"]).status_code == 429


def test_frame_count_is_limited(client, admin_user, student_user, student_profile):
    exam = _exam(client, _admin(client))
    assert _check(client, _student(client), exam["id"], ["PERSON_A"] * 7).status_code == 422


# --- Exam-start gate ------------------------------------------------------------


def test_exam_requiring_identity_cannot_start_without_a_verified_check(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=student).status_code == 403
    _check(client, student, exam["id"], ["PERSON_B"])
    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=student).status_code == 403
    _check(client, student, exam["id"], ["PERSON_A"])
    started = client.post(f"/api/student/exams/{exam['id']}/start", headers=student)
    assert started.status_code == 200, started.text


def test_a_stale_check_does_not_open_the_exam(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    _check(client, student, exam["id"], ["PERSON_A"])
    row = db_session.query(IdentityCheck).one()
    row.created_at = datetime.utcnow() - timedelta(minutes=6)
    db_session.commit()
    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=student).status_code == 403


def test_a_check_opens_the_exam_for_five_minutes(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    _check(client, student, exam["id"], ["PERSON_A"])
    row = db_session.query(IdentityCheck).one()
    row.created_at = datetime.utcnow() - timedelta(minutes=4)
    db_session.commit()
    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=student).status_code == 200


def test_a_check_for_one_exam_does_not_open_another(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam_a = _exam(client, admin)
    exam_b = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    _check(client, student, exam_a["id"], ["PERSON_A"])
    assert client.post(f"/api/student/exams/{exam_b['id']}/start", headers=student).status_code == 403
    assert client.post(f"/api/student/exams/{exam_a['id']}/start", headers=student).status_code == 200


def test_exams_without_the_setting_start_normally(client, admin_user, student_user, student_profile):
    exam = _exam(client, _admin(client), require_identity_check=False)
    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=_student(client)).status_code == 200


# --- Real models (no people needed) -----------------------------------------------


def test_real_models_load_and_reject_an_image_without_a_face(monkeypatch):
    monkeypatch.undo()  # use the real decode_image / analyse
    blank = np.full((480, 640, 3), 128, dtype=np.uint8)
    with pytest.raises(fv.FaceImageError, match="No face"):
        fv.analyse(blank)


def test_decision_thresholds():
    assert fv.decide([0.9, 0.5, 0.46]).result == "verified"
    assert fv.decide([0.4, 0.35, 0.31]).result == "retry"
    assert fv.decide([0.1, 0.2, 0.05]).result == "not_verified"


# --- Phase 2: liveness, consent, challenge, approval, retention ---------------


def test_challenge_asks_for_both_turns_in_a_random_order(client, admin_user, student_user, student_profile):
    exam = _exam(client, _admin(client))
    student = _student(client)
    orders = {tuple(_challenge(client, student, exam["id"])["steps"]) for _ in range(30)}
    assert orders == {("left", "right"), ("right", "left")}


def test_a_photo_that_cannot_turn_fails_liveness(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    body = _check(client, _student(client), exam["id"], ["PERSON_A"] * 2, turns=("FLAT", "FLAT")).json()
    assert body["result"] == "retry"
    assert "Turn your head" in body["message"]
    assert db_session.query(IdentityCheck).one().result == "liveness_failed"


def test_turns_to_the_same_side_fail_liveness(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    body = _check(client, _student(client), exam["id"], ["PERSON_A"] * 2, turns=("TURN_L", "TURN_L")).json()
    assert body["result"] == "retry"


def test_swapping_people_during_the_turns_fails_liveness(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    ch = _challenge(client, student, exam["id"])
    frames = [{"step": "center", "image": _img("PERSON_A")}] + [
        {"step": step, "image": _img("PERSON_B " + ("TURN_L" if step == "left" else "TURN_R"))}
        for step in ch["steps"]
    ]
    body = client.post(
        f"/api/student/exams/{exam['id']}/identity-check",
        json={"challenge": ch["token"], "consent": True, "frames": frames},
        headers=student,
    ).json()
    assert body["result"] == "retry"
    assert "same person" in body["message"]


def test_the_clearest_of_several_turn_frames_is_used(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    ch = _challenge(client, student, exam["id"])
    turn = {"left": "TURN_L", "right": "TURN_R"}
    frames = [{"step": "center", "image": _img("PERSON_A")}, {"step": "center", "image": _img("PERSON_A")}]
    for step in ch["steps"]:
        # Too early, clear, then already turning back.
        frames += [
            {"step": step, "image": _img("PERSON_A FLAT")},
            {"step": step, "image": _img(f"PERSON_A {turn[step]}")},
            {"step": step, "image": _img("PERSON_A FLAT")},
        ]
    response = client.post(
        f"/api/student/exams/{exam['id']}/identity-check",
        json={"challenge": ch["token"], "consent": True, "frames": frames},
        headers=student,
    )
    assert response.json()["result"] == "verified", response.text


def test_no_clear_turn_in_any_frame_still_fails_liveness(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    ch = _challenge(client, student, exam["id"])
    frames = [{"step": "center", "image": _img("PERSON_A")}]
    for step in ch["steps"]:
        frames += [{"step": step, "image": _img("PERSON_A FLAT")} for _ in range(3)]
    response = client.post(
        f"/api/student/exams/{exam['id']}/identity-check",
        json={"challenge": ch["token"], "consent": True, "frames": frames},
        headers=student,
    )
    assert response.json()["result"] == "retry"
    assert "Turn your head" in response.json()["message"]


def test_brighten_lifts_a_dim_face_without_clipping():
    import numpy as np

    dim = np.full((10, 10, 3), 50, dtype=np.uint8)
    dim[0, 0] = 5
    dim[1, 1] = 200
    bright = fv.brighten(dim, 50.0)
    assert 110 <= int(bright[5, 5, 0]) <= 130  # face level lifted to about 120
    assert bright[0, 0, 0] < bright[5, 5, 0] < bright[1, 1, 0]  # order kept
    # Never more than x4, and a normal image is left alone.
    assert int(fv.brighten(np.full((2, 2, 3), 10, dtype=np.uint8), 10.0)[0, 0, 0]) == 40
    normal = np.full((2, 2, 3), 130, dtype=np.uint8)
    assert np.array_equal(fv.brighten(normal, 130.0), normal)


def test_consent_is_required(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    assert _check(client, _student(client), exam["id"], ["PERSON_A"], consent=False).status_code == 422


def test_forged_or_foreign_challenges_are_refused(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    other_exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    real = _challenge(client, student, exam["id"])
    forged = dict(real, token=real["token"][:-4] + "AAAA")
    assert _check(client, student, exam["id"], ["PERSON_A"], challenge=forged).json()["result"] == "retry"
    # A challenge issued for another exam does not work here.
    foreign = _challenge(client, student, other_exam["id"])
    assert _check(client, student, exam["id"], ["PERSON_A"], challenge=foreign).json()["result"] == "retry"


def test_expired_challenges_are_refused(client, admin_user, student_user, student_profile, monkeypatch):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    ch = _challenge(client, student, exam["id"])
    real_time = fv.time.time
    monkeypatch.setattr(fv.time, "time", lambda: real_time() + fv.CHALLENGE_TTL_SECONDS + 5)
    body = _check(client, student, exam["id"], ["PERSON_A"], challenge=ch).json()
    assert body["result"] == "retry"
    assert "too long" in body["message"]


def test_admin_sees_failed_checks_and_can_approve_in_person(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    _check(client, student, exam["id"], ["PERSON_B"])  # not verified
    listed = client.get("/api/admin/identity-checks?result=attention", headers=admin).json()
    assert listed["total"] == 1
    item = listed["items"][0]
    assert item["result"] == "not_verified" and item["score"] is not None and item["face_enrolled"] is True

    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=student).status_code == 403
    _send_live_photo(client, admin, student, item["student_db_id"], exam["id"])
    approved = client.post(
        "/api/admin/identity-checks/approve",
        json={"student_id": item["student_db_id"], "exam_id": exam["id"]},
        headers=admin,
    ).json()
    assert approved["result"] == "approved" and approved["reviewed_by"] == "admin1"
    assert "in person" in approved["reason"]
    assert client.post(f"/api/student/exams/{exam['id']}/start", headers=student).status_code == 200


def _send_live_photo(client, admin, student, student_db_id, exam_id, marker="PERSON_A"):
    target = {"student_id": student_db_id, "exam_id": exam_id}
    assert client.post("/api/admin/identity-checks/live-photo-request", json=target, headers=admin).status_code == 202
    assert client.get(f"/api/student/exams/{exam_id}/live-photo-request", headers=student).json()["requested"] is True
    sent = client.post(f"/api/student/exams/{exam_id}/live-photo", json={"image_base64": _img(marker)}, headers=student)
    assert sent.status_code == 204


def test_approval_needs_a_live_photo_first(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    target = {"student_id": student_profile.id, "exam_id": exam["id"]}
    refused = client.post("/api/admin/identity-checks/approve", json=target, headers=admin)
    assert refused.status_code == 409 and "live photo" in refused.json()["detail"]

    # Requested but not yet sent: the admin waits, approval still refused.
    client.post("/api/admin/identity-checks/live-photo-request", json=target, headers=admin)
    query = f"student_id={student_profile.id}&exam_id={exam['id']}"
    assert client.get(f"/api/admin/identity-checks/live-photo?{query}", headers=admin).json()["ready"] is False
    assert client.post("/api/admin/identity-checks/approve", json=target, headers=admin).status_code == 409

    sent = client.post(f"/api/student/exams/{exam['id']}/live-photo", json={"image_base64": _img("PERSON_A")}, headers=student)
    assert sent.status_code == 204
    # Only one photo per request.
    assert client.get(f"/api/student/exams/{exam['id']}/live-photo-request", headers=student).json() == {
        "requested": False,
        "approved_until": None,
    }
    again = client.post(f"/api/student/exams/{exam['id']}/live-photo", json={"image_base64": _img("PERSON_B")}, headers=student)
    assert again.status_code == 409

    photo = client.get(f"/api/admin/identity-checks/live-photo?{query}", headers=admin)
    assert photo.headers["cache-control"] == "no-store"
    body = photo.json()
    assert body["ready"] is True and body["captured_at"]
    assert b"PERSON_A" in base64.b64decode(body["image_base64"])
    assert body["score"] == pytest.approx(1.0)

    assert client.post("/api/admin/identity-checks/approve", json=target, headers=admin).status_code == 200
    # The student's page learns of the approval from the same poll.
    status_now = client.get(f"/api/student/exams/{exam['id']}/live-photo-request", headers=student).json()
    assert status_now["requested"] is False and status_now["approved_until"] is not None
    # The photo is gone once used.
    assert client.get(f"/api/admin/identity-checks/live-photo?{query}", headers=admin).json()["ready"] is False


def test_live_photo_is_refused_unless_requested_and_valid(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam = _exam(client, admin)
    student = _student(client)
    unasked = client.post(f"/api/student/exams/{exam['id']}/live-photo", json={"image_base64": _img("PERSON_A")}, headers=student)
    assert unasked.status_code == 409
    target = {"student_id": student_profile.id, "exam_id": exam["id"]}
    client.post("/api/admin/identity-checks/live-photo-request", json=target, headers=admin)
    not_jpeg = base64.b64encode(b"GIF89a" + bytes(32)).decode()
    assert client.post(f"/api/student/exams/{exam['id']}/live-photo", json={"image_base64": not_jpeg}, headers=student).status_code == 422
    # Without an enrolled photo there is no match score, but the photo still shows.
    client.post(f"/api/student/exams/{exam['id']}/live-photo", json={"image_base64": _img("PERSON_A")}, headers=student)
    photo = client.get(f"/api/admin/identity-checks/live-photo?student_id={student_profile.id}&exam_id={exam['id']}", headers=admin)
    assert photo.json()["ready"] is True and photo.json()["score"] is None
    # Students cannot ask for or see photos.
    assert client.post("/api/admin/identity-checks/live-photo-request", json=target, headers=student).status_code == 403
    assert client.get(f"/api/admin/identity-checks/live-photo?student_id={student_profile.id}&exam_id={exam['id']}", headers=student).status_code == 403


def test_live_photos_expire(monkeypatch):
    store = live_photo.LivePhotoStore()
    store.request(1, 2, "admin1")
    assert store.store(1, 2, b"photo")
    real_time = live_photo.time.time
    monkeypatch.setattr(live_photo.time, "time", lambda: real_time() + live_photo.LIVE_PHOTO_TTL_SECONDS + 1)
    assert store.photo(1, 2) is None and not store.is_requested(1, 2)


def test_students_cannot_list_or_approve(client, admin_user, student_user, student_profile):
    exam = _exam(client, _admin(client))
    student = _student(client)
    assert client.get("/api/admin/identity-checks", headers=student).status_code == 403
    response = client.post(
        "/api/admin/identity-checks/approve",
        json={"student_id": student_profile.id, "exam_id": exam["id"]},
        headers=student,
    )
    assert response.status_code == 403


def test_old_checks_are_deleted_after_the_retention_period(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    _check(client, student, exam["id"], ["PERSON_B"])
    old = db_session.query(IdentityCheck).one()
    old.created_at = datetime.utcnow() - timedelta(days=91)
    db_session.commit()
    _check(client, student, exam["id"], ["PERSON_A"])
    db_session.expire_all()
    assert [c.result for c in db_session.query(IdentityCheck).all()] == ["verified"]


def test_liveness_rules_directly():
    def turned(yaw, emb=PERSON_A):
        return fv.FaceAnalysis(emb.copy(), 200, 100.0, 120.0, 0.8, yaw)

    assert fv.liveness_problem({"left": turned(0.3), "right": turned(-0.3)}, PERSON_A) is None
    assert fv.liveness_problem({"left": turned(0.05), "right": turned(-0.3)}, PERSON_A)
    assert fv.liveness_problem({"left": turned(0.3), "right": turned(0.3)}, PERSON_A)
    assert fv.liveness_problem({"left": turned(0.3)}, PERSON_A)
    assert fv.liveness_problem({"left": turned(0.3, PERSON_B), "right": turned(-0.3, PERSON_B)}, PERSON_A)


# --- Phase 3: re-checks during the exam -------------------------------------------


def _started_session(client, admin, student_profile):
    """An identity-checked exam, enrolled with PERSON_A, already started."""
    exam = _exam(client, admin)
    _enrol(client, admin, student_profile)
    student = _student(client)
    _check(client, student, exam["id"], ["PERSON_A"])
    session = client.post(f"/api/student/exams/{exam['id']}/start", headers=student).json()
    return exam, student, session


def _recheck(client, student, session_id, markers, trigger="periodic"):
    return client.post(
        f"/api/student/sessions/{session_id}/identity-recheck",
        json={"frames": [_img(m) for m in markers], "trigger": trigger},
        headers=student,
    )


def _age_rechecks(db_session, seconds):
    for row in db_session.query(IdentityCheck).filter(IdentityCheck.result.like("recheck%")).all():
        row.created_at = row.created_at - timedelta(seconds=seconds)
    db_session.commit()


def test_matching_recheck_records_ok_and_creates_no_violation(client, admin_user, student_user, student_profile, db_session):
    from app.models.monitoring_event import MonitoringEvent

    exam, student, session = _started_session(client, _admin(client), student_profile)
    response = _recheck(client, student, session["id"], ["PERSON_A", "PERSON_A"])
    assert response.status_code == 200 and response.json() == {"status": "received"}
    assert db_session.query(IdentityCheck).filter_by(result="recheck_ok").count() == 1
    assert db_session.query(MonitoringEvent).count() == 0


def test_mismatch_becomes_a_high_violation_with_evidence(client, admin_user, student_user, student_profile, db_session):
    from app.models.evidence import Evidence
    from app.models.monitoring_event import MonitoringEvent

    admin = _admin(client)
    exam, student, session = _started_session(client, admin, student_profile)
    response = _recheck(client, student, session["id"], ["PERSON_B", "PERSON_B"], trigger="face_returned")
    # The student is never told the outcome.
    assert response.json() == {"status": "received"}

    event = db_session.query(MonitoringEvent).one()
    assert event.event_type == "IDENTITY_MISMATCH"
    assert event.severity == "high" and event.status == "PENDING_REVIEW"
    assert event.source == "server_face_recheck"
    assert event.confidence > 0.9
    assert db_session.query(Evidence).filter_by(event_id=event.id).count() == 1

    listed = client.get("/api/monitoring/events?event_type=IDENTITY_MISMATCH", headers=admin).json()
    assert listed["total"] == 1
    assert client.get("/api/admin/identity-checks?result=rechecks", headers=admin).json()["items"][0]["result"] == "recheck_mismatch"


def test_rechecks_are_rate_limited(client, admin_user, student_user, student_profile, db_session):
    from app.models.monitoring_event import MonitoringEvent

    exam, student, session = _started_session(client, _admin(client), student_profile)
    _recheck(client, student, session["id"], ["PERSON_A"])
    _recheck(client, student, session["id"], ["PERSON_B"])  # too soon: ignored
    assert db_session.query(IdentityCheck).filter(IdentityCheck.result.like("recheck%")).count() == 1
    assert db_session.query(MonitoringEvent).count() == 0


def test_a_sustained_mismatch_raises_one_violation(client, admin_user, student_user, student_profile, db_session):
    from app.models.monitoring_event import MonitoringEvent

    exam, student, session = _started_session(client, _admin(client), student_profile)
    _recheck(client, student, session["id"], ["PERSON_B"])
    _age_rechecks(db_session, 60)
    _recheck(client, student, session["id"], ["PERSON_B"])
    assert db_session.query(IdentityCheck).filter_by(result="recheck_mismatch").count() == 2
    assert db_session.query(MonitoringEvent).filter_by(event_type="IDENTITY_MISMATCH").count() == 1


def test_unusable_frames_are_skipped_silently(client, admin_user, student_user, student_profile, db_session):
    from app.models.monitoring_event import MonitoringEvent

    exam, student, session = _started_session(client, _admin(client), student_profile)
    assert _recheck(client, student, session["id"], ["NOFACE", "NOFACE"]).json() == {"status": "received"}
    assert db_session.query(IdentityCheck).filter_by(result="recheck_skipped").count() == 1
    assert db_session.query(MonitoringEvent).count() == 0


def test_rechecks_do_nothing_when_the_exam_does_not_require_identity(client, admin_user, student_user, student_profile, db_session):
    admin = _admin(client)
    exam = _exam(client, admin, require_identity_check=False)
    _enrol(client, admin, student_profile)
    student = _student(client)
    session = client.post(f"/api/student/exams/{exam['id']}/start", headers=student).json()
    _recheck(client, student, session["id"], ["PERSON_B"])
    assert db_session.query(IdentityCheck).count() == 0


def test_rechecks_only_for_the_students_own_session(client, admin_user, student_user, student_profile):
    admin = _admin(client)
    exam, student, session = _started_session(client, admin, student_profile)
    assert _recheck(client, student, 99999, ["PERSON_A"]).status_code == 404
    assert _recheck(client, admin, session["id"], ["PERSON_A"]).status_code == 403


def test_students_cannot_report_an_identity_mismatch_themselves(client, admin_user, student_user, student_profile):
    exam, student, session = _started_session(client, _admin(client), student_profile)
    response = client.post(
        "/api/monitoring/events",
        json={
            "session_id": session["id"],
            "event_type": "IDENTITY_MISMATCH",
            "severity": "high",
            "confidence": 1.0,
            "duration_seconds": 0,
            "occurrences": 1,
            "source": "browser",
        },
        headers=student,
    )
    assert response.status_code == 422


def test_reviewer_can_see_the_photo_on_record_for_a_violation(client, admin_user, student_user, student_profile, db_session):
    from app.models.monitoring_event import MonitoringEvent

    admin = _admin(client)
    exam, student, session = _started_session(client, admin, student_profile)
    _recheck(client, student, session["id"], ["PERSON_B"])
    event = db_session.query(MonitoringEvent).one()
    photo = client.get(f"/api/monitoring/events/{event.id}/enrolled-photo", headers=admin)
    assert photo.status_code == 200 and photo.headers["content-type"] == "image/jpeg"
    assert client.get(f"/api/monitoring/events/{event.id}/enrolled-photo", headers=student).status_code == 403

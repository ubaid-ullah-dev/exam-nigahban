"""Face identity check: enrolment of a student's reference photo (admin) and
the 1:1 check a student passes before starting an exam that requires it.

Privacy: the photo is visible only to administrators and every view is
logged; live camera frames are analysed in memory and never stored -- only
the outcome and similarity score of each check are recorded.
"""

import base64
from collections import Counter
from datetime import datetime, timedelta

from typing import Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.api.routes.student_exams import _get_active_exam_or_404, get_current_student
from app.core.config import settings
from app.core.logging import log_event
from app.db.models import Exam, Student, User
from app.db.session import get_db
from app.models.face_identity import IdentityCheck, StudentFaceProfile
from app.services import face_verification as fv
from app.services.live_photo import LIVE_PHOTO_TTL_SECONDS, live_photos
from app.services.evidence_storage import (
    EvidenceValidationError,
    decode_and_validate_image,
    delete_evidence_file,
    read_evidence_image,
    save_face_photo,
)
from app.websocket.identity_updates import broadcast_identity_check

router = APIRouter(tags=["face-identity"])

# How long a successful check lets the student start the exam. Short, so a
# verified student cannot hand the computer to someone else and leave it
# for long before the exam starts (the first in-exam re-check follows
# within seconds of the start; see frontend useIdentityRechecks.js).
VERIFIED_FOR = timedelta(minutes=5)
# Attempts allowed per student and exam in ATTEMPT_WINDOW (stops guessing).
MAX_ATTEMPTS = 10
ATTEMPT_WINDOW = timedelta(minutes=10)
# 2 straight-on frames + 3 per head turn (the clearest turn is used).
MAX_FRAMES = 8

STUDENT_MESSAGES = {
    "verified": "Identity verified. Start the exam within 5 minutes.",
    "retry": "We could not confirm your identity yet. Face the camera directly in good light and try again.",
    "not_verified": "Your face does not match the photo on record. Ask the invigilator for help.",
    "not_enrolled": "No photo is on record for you. Ask the invigilator to add your photo.",
}


class FacePhotoUpload(BaseModel):
    image_base64: str = Field(min_length=1)


class FaceProfileStatus(BaseModel):
    enrolled: bool
    quality: float | None = None
    uploaded_at: datetime | None = None


class IdentityFrame(BaseModel):
    step: Literal["center", "left", "right"]
    image: str = Field(min_length=1)


class IdentityCheckRequest(BaseModel):
    challenge: str = Field(min_length=1, max_length=512)
    consent: bool
    frames: list[IdentityFrame] = Field(min_length=1, max_length=MAX_FRAMES)


class IdentityChallenge(BaseModel):
    token: str
    steps: list[str]
    expires_in: int


class IdentityCheckResponse(BaseModel):
    result: str
    message: str
    verified_until: datetime | None = None


# --- Admin: enrolment -------------------------------------------------------


def _student_or_404(student_id: int, db: Session) -> Student:
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")
    return student


def _profile(student_id: int, db: Session) -> StudentFaceProfile | None:
    return db.query(StudentFaceProfile).filter(StudentFaceProfile.student_id == student_id).first()


@router.get("/api/users/students/{student_id}/face-photo/status", response_model=FaceProfileStatus)
def face_photo_status(
    student_id: int,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> FaceProfileStatus:
    _student_or_404(student_id, db)
    profile = _profile(student_id, db)
    if profile is None:
        return FaceProfileStatus(enrolled=False)
    return FaceProfileStatus(enrolled=True, quality=profile.quality, uploaded_at=profile.uploaded_at)


@router.put("/api/users/students/{student_id}/face-photo", response_model=FaceProfileStatus)
def upload_face_photo(
    student_id: int,
    payload: FacePhotoUpload,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> FaceProfileStatus:
    """Enrols (or replaces) a student's reference photo after quality checks."""
    student = _student_or_404(student_id, db)
    try:
        image_bytes = decode_and_validate_image(payload.image_base64)
        analysis = fv.analyse(fv.decode_image(image_bytes), enrolment=True)
    except EvidenceValidationError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc))
    except fv.FaceImageError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc))

    now = datetime.utcnow()
    try:
        new_path = save_face_photo(image_bytes, student.id, now)
    except OSError:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to store the photo")

    profile = _profile(student.id, db)
    old_path = profile.image_path if profile else None
    if profile is None:
        profile = StudentFaceProfile(student_id=student.id)
        db.add(profile)
    profile.image_path = new_path
    profile.embedding_encrypted = fv.encrypt_embedding(analysis.embedding)
    profile.quality = analysis.quality
    profile.uploaded_by_admin_id = admin.id
    profile.uploaded_at = now
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        delete_evidence_file(new_path)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to save the photo")
    if old_path and old_path != new_path:
        delete_evidence_file(old_path)

    log_event("face.enrolled", student_id=student.student_id, admin=admin.username, quality=analysis.quality)
    return FaceProfileStatus(enrolled=True, quality=profile.quality, uploaded_at=profile.uploaded_at)


@router.get("/api/users/students/{student_id}/face-photo")
def view_face_photo(
    student_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    profile = _profile(student_id, db)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No photo on record")
    try:
        image = read_evidence_image(profile.image_path)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Photo file not found")
    log_event("face.photo_viewed", student_db_id=student_id, admin=admin.username)
    return Response(content=image, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.delete("/api/users/students/{student_id}/face-photo", status_code=status.HTTP_204_NO_CONTENT)
def delete_face_photo(
    student_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    profile = _profile(student_id, db)
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No photo on record")
    path = profile.image_path
    db.delete(profile)
    db.commit()
    delete_evidence_file(path)
    log_event("face.photo_deleted", student_db_id=student_id, admin=admin.username)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Student: the check before an exam ---------------------------------------

# A verified check lets the student start for VERIFIED_FOR; an in-person
# approval by an administrator for APPROVED_FOR.
APPROVED_FOR = timedelta(minutes=60)
NEEDS_ATTENTION = ("not_verified", "not_enrolled", "liveness_failed")


def latest_verified_check(student_id: int, exam_id: int, db: Session) -> IdentityCheck | None:
    """A verified check, or an admin approval, that still lets the student start."""
    now = datetime.utcnow()
    return (
        db.query(IdentityCheck)
        .filter(
            IdentityCheck.student_id == student_id,
            IdentityCheck.exam_id == exam_id,
            or_(
                (IdentityCheck.result == "verified") & (IdentityCheck.created_at >= now - VERIFIED_FOR),
                (IdentityCheck.result == "approved") & (IdentityCheck.created_at >= now - APPROVED_FOR),
            ),
        )
        .order_by(IdentityCheck.created_at.desc())
        .first()
    )


def _purge_old_checks(db: Session) -> None:
    cutoff = datetime.utcnow() - timedelta(days=settings.identity_check_retention_days)
    db.query(IdentityCheck).filter(IdentityCheck.created_at < cutoff).delete(synchronize_session=False)


def _record(
    db: Session,
    student: Student,
    exam: Exam,
    result: str,
    background_tasks: BackgroundTasks,
    score=None,
    frames=0,
    reason=None,
    reviewer_id=None,
):
    _purge_old_checks(db)
    row = IdentityCheck(
        student_id=student.id,
        exam_id=exam.id,
        result=result,
        score=score,
        frames_used=frames,
        reason=reason,
        reviewed_by_admin_id=reviewer_id,
        created_at=datetime.utcnow(),
    )
    db.add(row)
    db.commit()
    log_event("face.identity_check", student_id=student.student_id, exam_id=exam.id, result=result, score=score)
    if result in NEEDS_ATTENTION or result == "approved":
        background_tasks.add_task(
            broadcast_identity_check,
            check_id=row.id,
            result=result,
            student_name=student.full_name,
            exam_title=exam.title,
        )
    return row


@router.get("/api/student/exams/{exam_id}/identity-challenge", response_model=IdentityChallenge)
def identity_challenge(
    exam_id: int,
    student: Student = Depends(get_current_student),
    db: Session = Depends(get_db),
) -> IdentityChallenge:
    """A fresh, signed request for two head turns in random order."""
    exam = _get_active_exam_or_404(exam_id, db)
    token, steps, expires = fv.make_challenge(student.id, exam.id)
    return IdentityChallenge(token=token, steps=steps, expires_in=fv.CHALLENGE_TTL_SECONDS)


@router.post("/api/student/exams/{exam_id}/identity-check", response_model=IdentityCheckResponse)
def identity_check(
    exam_id: int,
    payload: IdentityCheckRequest,
    background_tasks: BackgroundTasks,
    student: Student = Depends(get_current_student),
    db: Session = Depends(get_db),
) -> IdentityCheckResponse:
    """Liveness (two head turns) plus a 1:1 match of the straight-on frames
    with the student's enrolled photo. The score is never returned."""
    exam = _get_active_exam_or_404(exam_id, db)
    if not payload.consent:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Consent is required for the identity check.",
        )

    recent = (
        db.query(IdentityCheck)
        .filter(
            IdentityCheck.student_id == student.id,
            IdentityCheck.exam_id == exam.id,
            IdentityCheck.created_at >= datetime.utcnow() - ATTEMPT_WINDOW,
        )
        .count()
    )
    if recent >= MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts. Wait a few minutes or ask the invigilator for help.",
        )

    try:
        steps = fv.read_challenge(payload.challenge, student.id, exam.id)
    except fv.FaceImageError as exc:
        return IdentityCheckResponse(result="retry", message=str(exc))

    profile = _profile(student.id, db)
    if profile is None:
        _record(db, student, exam, "not_enrolled", background_tasks)
        return IdentityCheckResponse(result="not_enrolled", message=STUDENT_MESSAGES["not_enrolled"])

    reference = fv.decrypt_embedding(profile.embedding_encrypted)
    center_scores: list[float] = []
    center_embedding = None
    turns: dict[str, fv.FaceAnalysis] = {}
    problems: list[str] = []
    for frame in payload.frames:
        if frame.step != "center" and frame.step not in steps:
            continue
        try:
            image = fv.decode_image(decode_and_validate_image(frame.image))
            if frame.step == "center":
                analysis = fv.analyse(image)
                center_scores.append(fv.similarity(reference, analysis.embedding))
                if center_embedding is None:
                    center_embedding = analysis.embedding
            else:
                # Several frames per turn: keep the most-turned one, so a
                # student who turns slowly or turns back early still passes.
                analysis = fv.analyse(image, require_frontal=False)
                previous = turns.get(frame.step)
                if previous is None or abs(analysis.yaw) > abs(previous.yaw):
                    turns[frame.step] = analysis
        except (EvidenceValidationError, fv.FaceImageError) as exc:
            problems.append(str(exc))

    if not center_scores:
        reason = Counter(problems).most_common(1)[0][0] if problems else "No usable frame."
        _record(db, student, exam, "rejected", background_tasks, reason=reason[:255])
        return IdentityCheckResponse(result="retry", message=reason)

    problem = fv.liveness_problem(turns, center_embedding)
    if problem:
        _record(db, student, exam, "liveness_failed", background_tasks, frames=len(payload.frames), reason=problem)
        return IdentityCheckResponse(result="retry", message=problem)

    decision = fv.decide(center_scores)
    row = _record(
        db, student, exam, decision.result, background_tasks, score=decision.score, frames=len(payload.frames)
    )
    verified_until = row.created_at + VERIFIED_FOR if decision.result == "verified" else None
    return IdentityCheckResponse(
        result=decision.result,
        message=STUDENT_MESSAGES[decision.result],
        verified_until=verified_until,
    )


# --- Admin: review and in-person approval -------------------------------------


class IdentityCheckItem(BaseModel):
    id: int
    student_db_id: int
    student_id: str
    student_name: str
    exam_id: int
    exam_title: str
    result: str
    score: float | None
    reason: str | None
    reviewed_by: str | None
    face_enrolled: bool
    created_at: datetime


class IdentityCheckList(BaseModel):
    items: list[IdentityCheckItem]
    page: int
    page_size: int
    total: int
    total_pages: int


class ApprovalRequest(BaseModel):
    student_id: int  # Student.id
    exam_id: int
    reason: str | None = Field(default=None, max_length=255)


@router.get("/api/admin/identity-checks", response_model=IdentityCheckList)
def list_identity_checks(
    result: str | None = Query(default=None, description="A result, or 'attention' for failed checks"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> IdentityCheckList:
    query = (
        db.query(IdentityCheck, Student, Exam)
        .join(Student, Student.id == IdentityCheck.student_id)
        .join(Exam, Exam.id == IdentityCheck.exam_id)
    )
    if result == "attention":
        query = query.filter(IdentityCheck.result.in_(NEEDS_ATTENTION))
    elif result == "rechecks":
        query = query.filter(IdentityCheck.result.in_(("recheck_ok", "recheck_mismatch", "recheck_skipped")))
    elif result:
        query = query.filter(IdentityCheck.result == result)
    else:
        # "All" lists checks before exams; the frequent in-exam re-checks
        # have their own filter so they do not bury everything else.
        query = query.filter(~IdentityCheck.result.in_(("recheck_ok", "recheck_skipped")))
    total = query.count()
    rows = (
        query.order_by(IdentityCheck.created_at.desc(), IdentityCheck.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    student_ids = {s.id for _, s, _ in rows}
    enrolled = {
        sid
        for (sid,) in db.query(StudentFaceProfile.student_id)
        .filter(StudentFaceProfile.student_id.in_(student_ids))
        .all()
    } if student_ids else set()
    reviewer_ids = {c.reviewed_by_admin_id for c, _, _ in rows if c.reviewed_by_admin_id}
    reviewers = dict(db.query(User.id, User.username).filter(User.id.in_(reviewer_ids)).all()) if reviewer_ids else {}
    items = [
        IdentityCheckItem(
            id=c.id,
            student_db_id=s.id,
            student_id=s.student_id,
            student_name=s.full_name,
            exam_id=e.id,
            exam_title=e.title,
            result=c.result,
            score=c.score,
            reason=c.reason,
            reviewed_by=reviewers.get(c.reviewed_by_admin_id),
            face_enrolled=s.id in enrolled,
            created_at=c.created_at,
        )
        for c, s, e in rows
    ]
    return IdentityCheckList(
        items=items, page=page, page_size=page_size, total=total, total_pages=(total + page_size - 1) // page_size
    )


@router.post("/api/admin/identity-checks/approve", response_model=IdentityCheckItem)
def approve_identity(
    payload: ApprovalRequest,
    background_tasks: BackgroundTasks,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> IdentityCheckItem:
    """An invigilator confirms the student's identity in person (e.g. by ID
    card). Lets the student start this exam for APPROVED_FOR."""
    student = _student_or_404(payload.student_id, db)
    exam = db.get(Exam, payload.exam_id)
    if exam is None or exam.voided_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Exam not found")
    # Never blind: the invigilator must have seen a fresh camera photo of
    # the student at this exam's computer before approving.
    if live_photos.photo(student.id, exam.id) is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Request a live photo from the student and compare it before approving",
        )
    reason = (payload.reason or "").strip() or "Identity confirmed in person by the invigilator"
    row = _record(db, student, exam, "approved", background_tasks, reason=reason[:255], reviewer_id=admin.id)
    live_photos.clear(student.id, exam.id)
    log_event("face.identity_approved", student_id=student.student_id, exam_id=exam.id, admin=admin.username)
    return IdentityCheckItem(
        id=row.id,
        student_db_id=student.id,
        student_id=student.student_id,
        student_name=student.full_name,
        exam_id=exam.id,
        exam_title=exam.title,
        result=row.result,
        score=None,
        reason=row.reason,
        reviewed_by=admin.username,
        face_enrolled=_profile(student.id, db) is not None,
        created_at=row.created_at,
    )


# --- Live photo for in-person approval ----------------------------------------
# Held in memory for LIVE_PHOTO_TTL_SECONDS only; never stored.


class LivePhotoTarget(BaseModel):
    student_id: int  # Student.id
    exam_id: int


class LivePhotoRequestStatus(BaseModel):
    requested: bool
    # Set once an invigilator has approved the student in person, so the
    # System check page can open the exam without another face check.
    approved_until: datetime | None = None


class LivePhotoUpload(BaseModel):
    image_base64: str = Field(min_length=1)


def _target_or_404(student_id: int, exam_id: int, db: Session) -> tuple[Student, Exam]:
    student = _student_or_404(student_id, db)
    exam = db.get(Exam, exam_id)
    if exam is None or exam.voided_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Exam not found")
    return student, exam


@router.post("/api/admin/identity-checks/live-photo-request", status_code=status.HTTP_202_ACCEPTED)
def request_live_photo(
    payload: LivePhotoTarget,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> dict:
    """Asks the student's System check page for a fresh camera photo."""
    student, exam = _target_or_404(payload.student_id, payload.exam_id, db)
    live_photos.request(student.id, exam.id, admin.username)
    log_event("face.live_photo_requested", student_id=student.student_id, exam_id=exam.id, admin=admin.username)
    return {"requested": True, "expires_in": LIVE_PHOTO_TTL_SECONDS}


class LivePhotoView(BaseModel):
    ready: bool  # False while the student's page has not sent it yet
    image_base64: str | None = None
    captured_at: datetime | None = None
    # Similarity to the enrolled photo (a hint; the invigilator decides).
    score: float | None = None


@router.get("/api/admin/identity-checks/live-photo", response_model=LivePhotoView)
def view_live_photo(
    response: Response,
    student_id: int = Query(...),
    exam_id: int = Query(...),
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> LivePhotoView:
    """The photo, once the student's page has sent it."""
    response.headers["Cache-Control"] = "no-store"
    student, exam = _target_or_404(student_id, exam_id, db)
    found = live_photos.photo(student.id, exam.id)
    if found is None:
        return LivePhotoView(ready=False)
    image, captured_at = found
    log_event("face.live_photo_viewed", student_id=student.student_id, exam_id=exam.id, admin=admin.username)
    return LivePhotoView(
        ready=True,
        image_base64=base64.b64encode(image).decode(),
        captured_at=datetime.utcfromtimestamp(captured_at),
        score=_live_photo_score(student.id, image, db),
    )


def _live_photo_score(student_db_id: int, image: bytes, db: Session) -> float | None:
    """Similarity to the enrolled photo, as a hint for the invigilator."""
    profile = _profile(student_db_id, db)
    if profile is None:
        return None
    try:
        reference = fv.decrypt_embedding(profile.embedding_encrypted)
        return fv.similarity(reference, fv.analyse(fv.decode_image(image), require_frontal=False).embedding)
    except Exception:  # a hint only; never block the photo
        return None


@router.delete("/api/admin/identity-checks/live-photo", status_code=status.HTTP_204_NO_CONTENT)
def discard_live_photo(
    student_id: int = Query(...),
    exam_id: int = Query(...),
    _admin: User = Depends(require_admin),
) -> Response:
    live_photos.clear(student_id, exam_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/api/student/exams/{exam_id}/live-photo-request", response_model=LivePhotoRequestStatus)
def live_photo_request_status(
    exam_id: int,
    student: Student = Depends(get_current_student),
    db: Session = Depends(get_db),
) -> LivePhotoRequestStatus:
    """Polled by the System check page while the identity check is not passed."""
    check = latest_verified_check(student.id, exam_id, db)
    approved_until = check.created_at + APPROVED_FOR if check is not None and check.result == "approved" else None
    return LivePhotoRequestStatus(requested=live_photos.is_requested(student.id, exam_id), approved_until=approved_until)


@router.post("/api/student/exams/{exam_id}/live-photo", status_code=status.HTTP_204_NO_CONTENT)
def upload_live_photo(
    exam_id: int,
    payload: LivePhotoUpload,
    student: Student = Depends(get_current_student),
) -> Response:
    try:
        image = decode_and_validate_image(payload.image_base64)
    except EvidenceValidationError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc))
    if not live_photos.store(student.id, exam_id, image):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="No photo was requested")
    log_event("face.live_photo_sent", student_id=student.student_id, exam_id=exam_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- During the exam: silent identity re-checks --------------------------------

# A re-check is accepted at most this often per student and exam.
RECHECK_MIN_INTERVAL = timedelta(seconds=45)
# One IDENTITY_MISMATCH violation per session in this window; further
# mismatches inside it are recorded as checks only, so a sustained swap
# produces one clear alert instead of a flood.
MISMATCH_EVENT_COOLDOWN = timedelta(minutes=3)
RECHECK_RESULTS = ("recheck_ok", "recheck_mismatch", "recheck_skipped")


class IdentityRecheckRequest(BaseModel):
    frames: list[str] = Field(min_length=1, max_length=3)
    trigger: Literal["periodic", "face_returned"] = "periodic"


class IdentityRecheckResponse(BaseModel):
    # Always "received": the student is never told the outcome.
    status: str = "received"


@router.post("/api/student/sessions/{session_id}/identity-recheck", response_model=IdentityRecheckResponse)
async def identity_recheck(
    session_id: int,
    payload: IdentityRecheckRequest,
    student: Student = Depends(get_current_student),
    db: Session = Depends(get_db),
) -> IdentityRecheckResponse:
    """Compares camera frames taken during the exam with the enrolled photo.

    A clear mismatch becomes an IDENTITY_MISMATCH violation (High) with the
    frame as evidence, reviewed like any other violation. Frames that are
    unusable (looking down at the keyboard, poor light) are simply skipped.
    """
    from app.api.routes.monitoring import (
        _broadcast_monitoring_event,
        _get_owned_active_session_or_404,
        _try_attach_evidence,
    )
    from app.models.monitoring_event import MonitoringEvent

    session_row = _get_owned_active_session_or_404(session_id, student, db)
    if session_row.status != "in_progress":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This exam session has ended")
    exam = db.get(Exam, session_row.exam_id)
    if exam is None or not exam.require_identity_check:
        return IdentityRecheckResponse()
    profile = _profile(student.id, db)
    if profile is None:
        return IdentityRecheckResponse()

    now = datetime.utcnow()
    recent = (
        db.query(IdentityCheck)
        .filter(
            IdentityCheck.student_id == student.id,
            IdentityCheck.exam_id == exam.id,
            IdentityCheck.result.in_(RECHECK_RESULTS),
            IdentityCheck.created_at >= now - RECHECK_MIN_INTERVAL,
        )
        .first()
    )
    if recent is not None:
        return IdentityRecheckResponse()

    reference = fv.decrypt_embedding(profile.embedding_encrypted)
    scored: list[tuple[float, str]] = []
    for frame in payload.frames:
        try:
            image = fv.decode_image(decode_and_validate_image(frame))
            scored.append((fv.similarity(reference, fv.analyse(image).embedding), frame))
        except (EvidenceValidationError, fv.FaceImageError):
            continue

    def record(result, score=None, reason=None):
        db.add(
            IdentityCheck(
                student_id=student.id,
                exam_id=exam.id,
                result=result,
                score=score,
                frames_used=len(payload.frames),
                reason=reason,
                created_at=now,
            )
        )
        db.commit()
        log_event("face.identity_recheck", student_id=student.student_id, session_id=session_id, result=result, score=score)

    if not scored:
        record("recheck_skipped", reason="No usable frame")
        return IdentityRecheckResponse()

    median = round(float(sorted(s for s, _ in scored)[len(scored) // 2]), 4)
    if median >= settings.face_retry_threshold:
        record("recheck_ok", score=median)
        return IdentityRecheckResponse()

    record("recheck_mismatch", score=median, reason=f"Re-check ({payload.trigger})")
    already_flagged = (
        db.query(MonitoringEvent)
        .filter(
            MonitoringEvent.session_id == session_row.id,
            MonitoringEvent.event_type == "IDENTITY_MISMATCH",
            MonitoringEvent.detected_at >= now - MISMATCH_EVENT_COOLDOWN,
        )
        .first()
    )
    if already_flagged is not None:
        return IdentityRecheckResponse()

    event = MonitoringEvent(
        session_id=session_row.id,
        event_type="IDENTITY_MISMATCH",
        # How sure the system is that this is NOT the enrolled student.
        confidence=round(max(0.0, min(1.0, 1.0 - median)), 4),
        duration_seconds=0.0,
        occurrences=1,
        severity="high",
        source="server_face_recheck",
        detected_at=now,
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    log_event("monitoring.event.recorded", event_id=event.id, session_id=event.session_id, event_type=event.event_type, severity="high")
    await _broadcast_monitoring_event(event)
    worst_frame = min(scored, key=lambda pair: pair[0])[1]
    _try_attach_evidence(worst_frame, event, db)
    return IdentityRecheckResponse()


@router.get("/api/monitoring/events/{event_id}/enrolled-photo")
def enrolled_photo_for_event(
    event_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    """The enrolled photo of the student behind a violation, so a reviewer
    can compare it side by side with the evidence (e.g. Identity Mismatch)."""
    from app.models.exam_session import ExamSession
    from app.models.monitoring_event import MonitoringEvent

    event = db.get(MonitoringEvent, event_id)
    if event is None or event.voided_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Monitoring event not found")
    session_row = db.get(ExamSession, event.session_id)
    profile = _profile(session_row.student_id, db) if session_row else None
    if profile is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No photo on record")
    try:
        image = read_evidence_image(profile.image_path)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Photo file not found")
    log_event("face.photo_viewed", event_id=event_id, admin=admin.username)
    return Response(content=image, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

"""Short camera clips attached to eye-gaze violations (Phase G4).

The student's browser uploads one ~10 s clip right after a GAZE_* event is
recorded. Administrators play it from the evidence review panel; every view
is logged. Ignoring the event deletes the clip immediately
(app/services/event_clips.py).
"""

import hashlib
import logging
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.api.deps import require_admin
from app.api.routes.student_exams import get_current_student
from app.core.logging import log_event
from app.core.monitoring_constants import GAZE_EVENT_TYPES, MAX_EVENT_CLIP_BYTES
from app.db.models import EventClip, Exam, ExamSession, MonitoringEvent, Student, User
from app.db.session import get_db
from app.services.event_clips import detect_clip_content_type, purge_expired_unreviewed_clips
from app.services.evidence_storage import delete_evidence_file, read_evidence_image, save_event_clip

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/monitoring", tags=["event-clips"])

# The clip is recorded for ~3 s after the event and then encoded in the
# browser, so it arrives shortly after the event; this window covers slow
# connections while preventing a clip from being attached to an old event.
UPLOAD_WINDOW = timedelta(minutes=10)


def _get_visible_event_or_404(event_id: int, db: Session) -> MonitoringEvent:
    event = db.get(MonitoringEvent, event_id)
    if event is None or event.voided_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Monitoring event not found")
    return event


@router.post("/events/{event_id}/clip", status_code=status.HTTP_201_CREATED)
async def upload_event_clip(
    event_id: int,
    clip: UploadFile = File(...),
    duration_ms: int = Form(..., ge=0, le=60_000),
    student: Student = Depends(get_current_student),
    db: Session = Depends(get_db),
) -> dict:
    event = _get_visible_event_or_404(event_id, db)
    session_row = db.get(ExamSession, event.session_id)
    # Another student's event answers exactly like a missing one.
    if session_row is None or session_row.student_id != student.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Monitoring event not found")

    if event.event_type not in GAZE_EVENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Clips can only be attached to an eye-gaze event",
        )
    exam = db.get(Exam, session_row.exam_id)
    if exam is None or not exam.monitor_eye_gaze:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This exam does not monitor eye gaze")
    if datetime.utcnow() - event.detected_at > UPLOAD_WINDOW:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="The upload window for this event has closed")
    # Already ignored before the clip arrived: it is never stored.
    if event.status == "IGNORED":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This event has already been ignored")
    if db.query(EventClip).filter(EventClip.event_id == event.id).first() is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This event already has a clip")

    data = await clip.read(MAX_EVENT_CLIP_BYTES + 1)
    if not data:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="The clip is empty")
    if len(data) > MAX_EVENT_CLIP_BYTES:
        raise HTTPException(status_code=status.HTTP_413_CONTENT_TOO_LARGE, detail="The clip is too large")
    content_type = detect_clip_content_type(data)
    if content_type is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="The clip must be a WebM or MP4 video"
        )

    captured_at = datetime.utcnow()
    try:
        relative_path = save_event_clip(data, event.id, captured_at, content_type)
    except OSError:
        logger.exception("Failed to store the clip for event %s", event.id)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to store the clip")

    row = EventClip(
        event_id=event.id,
        clip_path=relative_path,
        content_type=content_type,
        size_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        duration_ms=duration_ms,
        captured_at=captured_at,
    )
    try:
        db.add(row)
        db.commit()
        db.refresh(row)
    except SQLAlchemyError:
        db.rollback()
        delete_evidence_file(relative_path)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Failed to record the clip")

    log_event("event_clip.stored", event_id=event.id, session_id=event.session_id, size_bytes=row.size_bytes)
    # Housekeeping while clips are in use: drop clips nobody reviewed in time.
    purge_expired_unreviewed_clips(db)
    return {"event_id": event.id, "size_bytes": row.size_bytes, "duration_ms": row.duration_ms}


@router.get("/events/{event_id}/clip")
def get_event_clip(
    event_id: int,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    _get_visible_event_or_404(event_id, db)
    row = db.query(EventClip).filter(EventClip.event_id == event_id).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This event has no clip")
    try:
        data = read_evidence_image(row.clip_path)
    except OSError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="The clip file was not found")

    # Every view is recorded: a clip shows the student and their surroundings.
    log_event("event_clip.viewed", event_id=event_id, admin=admin.username)
    return Response(content=data, media_type=row.content_type, headers={"Cache-Control": "no-store"})

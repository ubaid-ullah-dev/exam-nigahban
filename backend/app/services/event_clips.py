"""Lifecycle of eye-gaze event clips (app/models/event_clip.py).

- Ignored by an administrator  -> deleted immediately (file and row).
- Confirmed                    -> kept.
- Still unreviewed after UNREVIEWED_CLIP_RETENTION_DAYS -> deleted.

File deletion is best-effort and always happens after the database
decision is committed, so a failed review can never lose a clip.
"""

import logging
from datetime import datetime, timedelta

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.logging import log_event
from app.core.monitoring_constants import UNREVIEWED_CLIP_RETENTION_DAYS
from app.db.models import EventClip, MonitoringEvent
from app.services.evidence_storage import delete_evidence_file

logger = logging.getLogger(__name__)

# Magic bytes of the formats browsers record with MediaRecorder.
_WEBM_MAGIC = b"\x1a\x45\xdf\xa3"


def detect_clip_content_type(data: bytes) -> str | None:
    """'video/webm' or 'video/mp4' from the file's own bytes, else None."""
    if data.startswith(_WEBM_MAGIC):
        return "video/webm"
    if len(data) >= 12 and data[4:8] == b"ftyp":
        return "video/mp4"
    return None


def _delete_clips(db: Session, clips: list[EventClip], reason: str) -> int:
    if not clips:
        return 0
    paths = [(clip.event_id, clip.clip_path) for clip in clips]
    for clip in clips:
        db.delete(clip)
    try:
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        logger.exception("Failed to delete event clips (%s)", reason)
        return 0
    for event_id, path in paths:
        delete_evidence_file(path)
        log_event("event_clip.deleted", event_id=event_id, reason=reason)
    return len(paths)


def discard_clips_for_ignored_events(db: Session, event_ids: list[int]) -> int:
    """Deletes the clips of the given events that are now IGNORED."""
    if not event_ids:
        return 0
    clips = (
        db.query(EventClip)
        .join(MonitoringEvent, MonitoringEvent.id == EventClip.event_id)
        .filter(EventClip.event_id.in_(event_ids), MonitoringEvent.status == "IGNORED")
        .all()
    )
    return _delete_clips(db, clips, "ignored")


def purge_expired_unreviewed_clips(db: Session, now: datetime | None = None) -> int:
    """Deletes clips whose event is still unreviewed after the retention period."""
    cutoff = (now or datetime.utcnow()) - timedelta(days=UNREVIEWED_CLIP_RETENTION_DAYS)
    clips = (
        db.query(EventClip)
        .join(MonitoringEvent, MonitoringEvent.id == EventClip.event_id)
        .filter(EventClip.captured_at < cutoff, MonitoringEvent.status == "PENDING_REVIEW")
        .all()
    )
    return _delete_clips(db, clips, "expired")

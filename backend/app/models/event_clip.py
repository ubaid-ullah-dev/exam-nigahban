from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class EventClip(Base):
    """A short camera video (about 10 s) attached to an eye-gaze violation.

    Recorded in the student's browser only when a GAZE_* event fires: about
    7 s before the trigger and 3 s after. Deleted as soon as an
    administrator ignores the event, kept when it is confirmed, and deleted
    if it is still unreviewed after UNREVIEWED_CLIP_RETENTION_DAYS
    (app/services/event_clips.py). One clip per event.
    """

    __tablename__ = "event_clips"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)

    event_id: Mapped[int] = mapped_column(
        ForeignKey("monitoring_events.id"),
        nullable=False,
        unique=True,
        index=True,
    )

    clip_path: Mapped[str] = mapped_column(String(255), nullable=False)

    # video/webm or video/mp4, detected from the file itself.
    content_type: Mapped[str] = mapped_column(String(32), nullable=False)

    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)

    # SHA-256 of the stored bytes, so a report can show the clip was not
    # altered after it was received.
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)

    # Length reported by the browser (milliseconds).
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False)

    captured_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

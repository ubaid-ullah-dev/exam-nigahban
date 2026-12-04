from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class LiveViewAction(Base):
    """Audit record for the live camera wall: who turned live view on or
    off for an exam, and who opened a large view ("peek") of which
    candidate, and when. Append-only, like AdminAction. Live video itself
    is never recorded."""

    __tablename__ = "live_view_actions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    admin_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    exam_id: Mapped[int] = mapped_column(ForeignKey("exams.id"), nullable=False, index=True)
    # Set for PEEKED only.
    session_id: Mapped[int | None] = mapped_column(ForeignKey("exam_sessions.id"), nullable=True, index=True)
    # STARTED | STOPPED | PEEKED | SCREEN_PEEKED | LIVE_CHECK (watched one
    # candidate live while reviewing their violation)
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)

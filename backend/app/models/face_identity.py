from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, Integer, LargeBinary, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class StudentFaceProfile(Base):
    """The enrolled reference photo of one student, used only for a 1:1
    identity check against that same student before an exam.

    The face signature is stored encrypted (app/services/face_verification.py);
    the photo itself lives in evidence storage like other images.
    """

    __tablename__ = "student_face_profiles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    student_id: Mapped[int] = mapped_column(
        ForeignKey("students.id"), nullable=False, unique=True, index=True
    )
    image_path: Mapped[str] = mapped_column(String(255), nullable=False)
    embedding_encrypted: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)
    quality: Mapped[float] = mapped_column(Float, nullable=False)
    uploaded_by_admin_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False)
    uploaded_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)


class IdentityCheck(Base):
    """One identity check attempt by a student before starting an exam.

    No camera frames are stored: only the outcome and the similarity score,
    which is what the exam-start gate and the audit need.
    """

    __tablename__ = "identity_checks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id"), nullable=False, index=True)
    exam_id: Mapped[int] = mapped_column(ForeignKey("exams.id"), nullable=False, index=True)
    # verified | retry | not_verified | liveness_failed | rejected (unusable
    # frames) | not_enrolled | approved (confirmed in person by an admin)
    result: Mapped[str] = mapped_column(String(20), nullable=False)
    score: Mapped[float | None] = mapped_column(Float, nullable=True)
    frames_used: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Set only on "approved" rows: the administrator who confirmed it.
    reviewed_by_admin_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, nullable=False, index=True
    )

"""Optional live camera wall: admin endpoints (Phase L1).

Two levels of control:
  - Exam.allow_live_view: chosen when the exam is set up and shown to
    students on the Instructions page. Live view can never be turned on
    for an exam that did not tell its students in advance.
  - Exam.live_view_on: the live switch an admin turns on and off during
    the exam. Turning it off ends every stream at once.

Every switch and every "peek" (large view of one candidate) is recorded in
live_view_actions. No video passes through or is stored by the server.
"""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_admin
from app.core.logging import log_event
from app.db.models import (
    Exam,
    ExamSession,
    IdentityCheck,
    LiveViewAction,
    MonitoringEvent,
    Question,
    Student,
    StudentAnswer,
    User,
)
from app.db.session import get_db
from app.services.live_ice import ice_servers_for
from app.services.session_status import effective_session_status, session_deadline
from app.api.routes.enforcement import get_active_block
from app.websocket.live_relay import LIVE_CHECK_SECONDS, live_relay

router = APIRouter(prefix="/api/live", tags=["live-view"])


class LiveExam(BaseModel):
    id: int
    title: str
    live_view_on: bool
    # Screen peek is possible only on exams that use entire-screen sharing.
    require_screen_share: bool
    online_count: int
    in_progress_count: int


class LiveViolation(BaseModel):
    id: int
    event_type: str
    severity: str
    status: str
    detected_at: datetime


class LiveCandidate(BaseModel):
    session_id: int
    student_id: str
    full_name: str
    started_at: datetime
    online: bool
    viewers: int
    pending_violations: int
    # Session summary shown on live tiles and in the large view.
    ends_at: datetime
    total_violations: int
    violations_by_type: dict[str, int]
    # Newest first, at most RECENT_VIOLATIONS.
    recent_violations: list[LiveViolation]
    # Set while an enforcement pause is in force.
    paused_until: datetime | None
    # Latest identity result this session: verified | approved |
    # recheck_ok | recheck_mismatch (None when the exam has no identity check).
    identity: str | None
    # Native exams only (iSpring quizzes report their own progress).
    answered: int | None
    question_count: int | None


RECENT_VIOLATIONS = 5
IDENTITY_STATES = ("verified", "approved", "recheck_ok", "recheck_mismatch")


class LiveSwitchResponse(BaseModel):
    exam_id: int
    live_view_on: bool


class LiveAuditEntry(BaseModel):
    id: int
    action: str
    admin: str
    exam_id: int
    exam_title: str
    session_id: int | None
    student_name: str | None
    created_at: datetime


def _in_progress_sessions(db: Session, exam: Exam) -> list[ExamSession]:
    rows = db.query(ExamSession).filter(ExamSession.exam_id == exam.id, ExamSession.status == "in_progress").all()
    # A session past its deadline is over even before the next request marks it.
    return [
        row
        for row in rows
        if effective_session_status(row.status, row.started_at, exam.duration_minutes) == "in_progress"
    ]


def _get_live_exam_or_404(exam_id: int, db: Session) -> Exam:
    exam = db.get(Exam, exam_id)
    if exam is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Exam not found")
    return exam


def _record(db: Session, admin: User, exam: Exam, action: str, session_id: int | None = None) -> None:
    db.add(LiveViewAction(admin_id=admin.id, exam_id=exam.id, session_id=session_id, action=action))
    db.commit()
    log_event("live_view." + action.lower(), exam_id=exam.id, session_id=session_id, admin=admin.username)


@router.get("/ice-servers")
def get_ice_servers(user: User = Depends(get_current_user)) -> dict:
    """Connection helpers for the live camera wall (students and admins).
    TURN credentials, when configured, are per user and time-limited."""
    return {"ice_servers": ice_servers_for(f"user{user.id}")}


@router.get("/exams", response_model=list[LiveExam])
def list_live_exams(_admin: User = Depends(require_admin), db: Session = Depends(get_db)) -> list[LiveExam]:
    """Active exams that allow live view, with how many candidates are online."""
    exams = db.query(Exam).filter(Exam.allow_live_view.is_(True), Exam.status == "active").order_by(Exam.id.desc()).all()
    return [
        LiveExam(
            id=exam.id,
            title=exam.title,
            live_view_on=bool(exam.live_view_on),
            require_screen_share=bool(exam.require_screen_share),
            online_count=live_relay.online_count(exam.id),
            in_progress_count=len(_in_progress_sessions(db, exam)),
        )
        for exam in exams
    ]


async def _switch(exam_id: int, on: bool, admin: User, db: Session) -> LiveSwitchResponse:
    exam = _get_live_exam_or_404(exam_id, db)
    if on and not exam.allow_live_view:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This exam does not allow live view. Students must be told in advance (exam setting).",
        )
    if on and exam.status != "active":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Live view is only available for an active exam")
    if bool(exam.live_view_on) != on:
        exam.live_view_on = on
        _record(db, admin, exam, "STARTED" if on else "STOPPED")
    await live_relay.set_exam_live(exam.id, on)
    return LiveSwitchResponse(exam_id=exam.id, live_view_on=on)


@router.post("/exams/{exam_id}/start", response_model=LiveSwitchResponse)
async def start_live_view(exam_id: int, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    return await _switch(exam_id, True, admin, db)


@router.post("/exams/{exam_id}/stop", response_model=LiveSwitchResponse)
async def stop_live_view(exam_id: int, admin: User = Depends(require_admin), db: Session = Depends(get_db)):
    return await _switch(exam_id, False, admin, db)


@router.get("/exams/{exam_id}/candidates", response_model=list[LiveCandidate])
def list_live_candidates(
    exam_id: int, _admin: User = Depends(require_admin), db: Session = Depends(get_db)
) -> list[LiveCandidate]:
    """Candidates currently taking the exam: name, ID, online, alerts."""
    exam = _get_live_exam_or_404(exam_id, db)
    return _build_candidates(db, exam, _in_progress_sessions(db, exam))


def _build_candidates(db: Session, exam: Exam, sessions: list[ExamSession]) -> list[LiveCandidate]:
    """Each session's live summary: who, online, violations, time, status."""
    if not sessions:
        return []
    ids = [row.id for row in sessions]
    student_ids = [row.student_id for row in sessions]
    students = {s.id: s for s in db.query(Student).filter(Student.id.in_(student_ids)).all()}

    # Every (non-voided) violation of these sessions, newest first, in one query.
    events_by_session: dict[int, list[MonitoringEvent]] = {}
    for event in (
        db.query(MonitoringEvent)
        .filter(MonitoringEvent.session_id.in_(ids), MonitoringEvent.voided_at.is_(None))
        .order_by(MonitoringEvent.detected_at.desc(), MonitoringEvent.id.desc())
        .all()
    ):
        events_by_session.setdefault(event.session_id, []).append(event)

    paused = {row.id: get_active_block(row.id, db) for row in sessions}

    question_count = None
    answered: dict[int, int] = {}
    if exam.content_type != "ispring":
        question_count = db.query(Question).filter(Question.exam_id == exam.id).count()
        answered = dict(
            db.query(StudentAnswer.session_id, func.count(StudentAnswer.id))
            .filter(StudentAnswer.session_id.in_(ids))
            .group_by(StudentAnswer.session_id)
            .all()
        )

    identity: dict[int, str] = {}
    if exam.require_identity_check:
        checks = (
            db.query(IdentityCheck)
            .filter(
                IdentityCheck.exam_id == exam.id,
                IdentityCheck.student_id.in_(student_ids),
                IdentityCheck.result.in_(IDENTITY_STATES),
            )
            .order_by(IdentityCheck.created_at.asc(), IdentityCheck.id.asc())
            .all()
        )
        for check in checks:  # ascending, so the newest wins
            identity[check.student_id] = check.result

    result = []
    for row in sorted(sessions, key=lambda r: (students[r.student_id].full_name or "").lower()):
        student = students[row.student_id]
        events = events_by_session.get(row.id, [])
        by_type: dict[str, int] = {}
        for event in events:
            by_type[event.event_type] = by_type.get(event.event_type, 0) + 1
        block = paused.get(row.id)
        result.append(
            LiveCandidate(
                session_id=row.id,
                student_id=student.student_id,
                full_name=student.full_name,
                started_at=row.started_at,
                online=live_relay.is_online(row.id),
                viewers=live_relay.viewer_count(row.id),
                pending_violations=sum(1 for e in events if e.status == "PENDING_REVIEW"),
                ends_at=session_deadline(row.started_at, exam.duration_minutes),
                total_violations=len(events),
                violations_by_type=by_type,
                recent_violations=[
                    LiveViolation(
                        id=e.id,
                        event_type=e.event_type,
                        severity=e.severity,
                        status=e.status,
                        detected_at=e.detected_at,
                    )
                    for e in events[:RECENT_VIOLATIONS]
                ],
                paused_until=block.blocked_until if block else None,
                identity=identity.get(row.student_id) if exam.require_identity_check else None,
                answered=answered.get(row.id, 0) if question_count is not None else None,
                question_count=question_count,
            )
        )
    return result


class LiveCheckResponse(BaseModel):
    session_id: int
    expires_in: int
    online: bool
    require_screen_share: bool


def _get_session_and_exam(session_id: int, db: Session) -> tuple[ExamSession, Exam]:
    row = db.get(ExamSession, session_id)
    exam = db.get(Exam, row.exam_id) if row else None
    if row is None or exam is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Exam session not found")
    return row, exam


@router.get("/sessions/{session_id}/summary", response_model=LiveCandidate)
def live_session_summary(
    session_id: int, _admin: User = Depends(require_admin), db: Session = Depends(get_db)
) -> LiveCandidate:
    """One candidate's session summary (the evidence review's side panel)."""
    row, exam = _get_session_and_exam(session_id, db)
    if effective_session_status(row.status, row.started_at, exam.duration_minutes) != "in_progress":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This exam session has ended")
    return _build_candidates(db, exam, [row])[0]


@router.post("/sessions/{session_id}/check", response_model=LiveCheckResponse)
async def start_live_check(
    session_id: int, admin: User = Depends(require_admin), db: Session = Depends(get_db)
) -> LiveCheckResponse:
    """Makes one candidate watchable for a short time while an admin reviews
    one of their violations, even if live view is off for the exam. Calling
    it again renews it; it ends by itself after LIVE_CHECK_SECONDS. Only on
    exams whose students were told in advance (allow_live_view)."""
    row, exam = _get_session_and_exam(session_id, db)
    if effective_session_status(row.status, row.started_at, exam.duration_minutes) != "in_progress":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This exam session has ended")
    if not exam.allow_live_view:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This exam does not allow live view. Students must be told in advance (exam setting).",
        )
    if await live_relay.grant(row.id):
        _record(db, admin, exam, "LIVE_CHECK", session_id=row.id)
    return LiveCheckResponse(
        session_id=row.id,
        expires_in=LIVE_CHECK_SECONDS,
        online=live_relay.is_online(row.id),
        require_screen_share=bool(exam.require_screen_share),
    )


@router.delete("/sessions/{session_id}/check", status_code=status.HTTP_204_NO_CONTENT)
async def end_live_check(session_id: int, _admin: User = Depends(require_admin)) -> None:
    """Ends a live check straight away (review closed or decided)."""
    await live_relay.revoke(session_id)


@router.post("/sessions/{session_id}/peek", status_code=status.HTTP_204_NO_CONTENT)
def record_peek(
    session_id: int,
    target: Literal["camera", "screen"] = "camera",
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> None:
    """Records that an admin opened a large view of one candidate's camera,
    or their live screen (screen-share exams)."""
    row = db.get(ExamSession, session_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Exam session not found")
    exam = db.get(Exam, row.exam_id)
    if exam is None or not exam.live_view_on:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Live view is off for this exam")
    if target == "screen" and not exam.require_screen_share:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This exam does not use screen sharing")
    _record(db, admin, exam, "SCREEN_PEEKED" if target == "screen" else "PEEKED", session_id=row.id)


@router.get("/audit", response_model=list[LiveAuditEntry])
def list_live_view_audit(
    limit: int = Query(100, ge=1, le=500),
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
) -> list[LiveAuditEntry]:
    """Newest first: every live-view switch and peek."""
    rows = (
        db.query(LiveViewAction, User.username, Exam.title, Student.full_name)
        .join(User, User.id == LiveViewAction.admin_id)
        .join(Exam, Exam.id == LiveViewAction.exam_id)
        .outerjoin(ExamSession, ExamSession.id == LiveViewAction.session_id)
        .outerjoin(Student, Student.id == ExamSession.student_id)
        .order_by(LiveViewAction.id.desc())
        .limit(limit)
        .all()
    )
    return [
        LiveAuditEntry(
            id=action.id,
            action=action.action,
            admin=username,
            exam_id=action.exam_id,
            exam_title=title,
            session_id=action.session_id,
            student_name=full_name,
            created_at=action.created_at,
        )
        for action, username, title, full_name in rows
    ]

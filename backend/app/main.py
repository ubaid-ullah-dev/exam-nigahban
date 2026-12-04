from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import (
    admin_dashboard,
    audit,
    auth,
    enforcement,
    evidence,
    exams,
    face_identity,
    ispring,
    monitoring,
    monitoring_rules,
    questions,
    reports,
    screen_captures,
    event_clips,
    live_view,
    student_exams,
    users,
    void,
)
from app.core.config import settings
from app.core.logging import configure_logging
from app.websocket import router as websocket_router

# Installed before the app is built so every logger created during import
# is covered, and so a startup failure is reported in the same format as
# everything else.
configure_logging()

app = FastAPI(
    title="Exam Nigahban API",
    description="AI-assisted online examination monitoring system",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in settings.cors_origins.split(",")],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(users.router)
app.include_router(exams.router)
app.include_router(ispring.router)
app.include_router(questions.router)
app.include_router(student_exams.router)
app.include_router(monitoring.router)
app.include_router(evidence.router)
app.include_router(screen_captures.router)
app.include_router(event_clips.router)
app.include_router(live_view.router)
app.include_router(admin_dashboard.router)
app.include_router(monitoring_rules.router)
app.include_router(enforcement.router)
app.include_router(reports.router)
app.include_router(void.router)
app.include_router(audit.router)
app.include_router(face_identity.router)
app.include_router(websocket_router.router)


@app.get("/health")
async def health_check() -> dict[str, str]:
    return {
        "status": "ok",
        "service": "exam-nigahban-api",
    }

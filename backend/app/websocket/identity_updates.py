"""Tells connected admins about identity checks that need a person.

Sent when a student's check fails (face does not match, or no photo on
record) and when an administrator approves a student, so every invigilator's
Identity Checks page and notification bell update live. Scheduled as a
background task after the database commit; delivery errors are logged and
swallowed, like the other admin broadcasts.
"""

import logging

from app.websocket.manager import manager as websocket_manager

logger = logging.getLogger(__name__)


async def broadcast_identity_check(
    *, check_id: int, result: str, student_name: str, exam_title: str
) -> None:
    message = {
        "type": "identity_check",
        "check_id": check_id,
        "result": result,
        "student_name": student_name,
        "exam_title": exam_title,
    }
    try:
        await websocket_manager.broadcast(message)
    except Exception:
        logger.exception("Failed to broadcast identity check %s", check_id)

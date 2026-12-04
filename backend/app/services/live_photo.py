"""Live photo for in-person identity approval.

Before an invigilator approves a student whose face check failed, they ask
the student's System check page for a fresh camera photo and compare it
with the photo on record. The photo is held in memory only, for a few
minutes, and is never written to disk or the database: it exists solely so
an approval is never given blindly. The API runs one worker (see
backend/Procfile), so every request meets the same store.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

# How long a request and its photo are kept.
LIVE_PHOTO_TTL_SECONDS = 10 * 60


@dataclass
class _Entry:
    requested_at: float
    requested_by: str
    photo: bytes | None = None
    captured_at: float | None = None


class LivePhotoStore:
    def __init__(self) -> None:
        self._entries: dict[tuple[int, int], _Entry] = {}

    def _purge(self) -> None:
        cutoff = time.time() - LIVE_PHOTO_TTL_SECONDS
        for key in [k for k, e in self._entries.items() if e.requested_at < cutoff]:
            del self._entries[key]

    def request(self, student_id: int, exam_id: int, admin: str) -> None:
        """Asks for a new photo; any earlier one is discarded."""
        self._purge()
        self._entries[(student_id, exam_id)] = _Entry(requested_at=time.time(), requested_by=admin)

    def is_requested(self, student_id: int, exam_id: int) -> bool:
        self._purge()
        entry = self._entries.get((student_id, exam_id))
        return entry is not None and entry.photo is None

    def store(self, student_id: int, exam_id: int, photo: bytes) -> bool:
        """Keeps the photo if one was requested. Returns False otherwise."""
        self._purge()
        entry = self._entries.get((student_id, exam_id))
        if entry is None or entry.photo is not None:
            return False
        entry.photo = photo
        entry.captured_at = time.time()
        return True

    def photo(self, student_id: int, exam_id: int) -> tuple[bytes, float] | None:
        self._purge()
        entry = self._entries.get((student_id, exam_id))
        if entry is None or entry.photo is None:
            return None
        return entry.photo, entry.captured_at

    def clear(self, student_id: int, exam_id: int) -> None:
        self._entries.pop((student_id, exam_id), None)


live_photos = LivePhotoStore()

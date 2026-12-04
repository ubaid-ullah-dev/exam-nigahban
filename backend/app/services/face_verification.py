"""Face identity verification: 1:1 comparison of a student's enrolled photo
with frames from their camera before an exam starts.

Models (OpenCV model zoo, both run on CPU, loaded once per process):
  * YuNet (face_detection_yunet_2023mar.onnx, MIT) finds faces and their
    five landmarks (eyes, nose tip, mouth corners).
  * SFace (face_recognition_sface_2021dec_int8.onnx, Apache-2.0) turns an
    aligned face into a 128-number signature; two signatures are compared
    by cosine similarity.

Only signatures are compared; photos are never searched against each other.
Thresholds live in settings (face_match_threshold / face_retry_threshold).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import random
import statistics
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings

MODEL_DIR = Path(__file__).resolve().parents[2] / "ai_models"
DETECTOR_MODEL = MODEL_DIR / "face_detection_yunet_2023mar.onnx"
RECOGNIZER_MODEL = MODEL_DIR / "face_recognition_sface_2021dec_int8.onnx"

DETECTION_SCORE = 0.85
MIN_FACE_WIDTH_PX = 64            # live frames
MIN_ENROL_FACE_WIDTH_PX = 110     # enrolment photo
MIN_SHARPNESS = 15.0              # variance of the Laplacian on the face; webcams are soft
# Face brightness (mean grey level of the face, 0-255). Below 35 there is
# too little detail to match; between 35 and NORMALISE_BELOW the image is
# brightened (linearly) before matching, so ordinary dim rooms still work.
MIN_BRIGHTNESS, MAX_BRIGHTNESS = 35.0, 215.0
NORMALISE_BELOW = 80.0
NORMALISE_TARGET = 120.0
MAX_GAIN = 4.0
MAX_YAW_RATIO = 0.35              # nose offset from the eye midpoint / eye distance
# Liveness: a head turn must move the nose at least this far towards one
# eye (frontal faces measure about 0.0-0.05), and the two requested turns
# must go to opposite sides.
TURN_MIN_YAW = 0.15
TURN_MIN_SIMILARITY = 0.20        # a turned face must still be the same person
CHALLENGE_TTL_SECONDS = 120
MAX_IMAGE_SIDE_PX = 1280          # larger images are scaled down first
EMBEDDING_SIZE = 128


class FaceImageError(ValueError):
    """The image cannot be used; the message is safe to show to the user."""


@dataclass(frozen=True)
class FaceAnalysis:
    embedding: np.ndarray  # float32, shape (1, 128)
    face_width_px: int
    sharpness: float
    brightness: float
    quality: float          # 0..1, for display only
    yaw: float = 0.0        # signed head turn: + towards the left eye, - towards the right eye


@dataclass(frozen=True)
class MatchResult:
    result: str             # "verified" | "retry" | "not_verified"
    score: float            # median cosine similarity
    frames_used: int


_lock = threading.Lock()
_detector = None
_recognizer = None


def _models():
    global _detector, _recognizer
    with _lock:
        if _detector is None:
            if not DETECTOR_MODEL.exists() or not RECOGNIZER_MODEL.exists():
                raise RuntimeError(f"Face models are missing from {MODEL_DIR}")
            _detector = cv2.FaceDetectorYN.create(str(DETECTOR_MODEL), "", (320, 320), DETECTION_SCORE, 0.3, 50)
            _recognizer = cv2.FaceRecognizerSF.create(str(RECOGNIZER_MODEL), "")
        return _detector, _recognizer


def decode_image(data: bytes) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise FaceImageError("The image could not be read.")
    h, w = image.shape[:2]
    scale = MAX_IMAGE_SIDE_PX / max(h, w)
    if scale < 1:
        image = cv2.resize(image, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    return image


def _signed_yaw(face: np.ndarray) -> float:
    """Nose offset from the eye midpoint, as a fraction of the eye distance.

    Landmarks: right eye (4,5), left eye (6,7), nose tip (8,9). Measured
    relative to the face's own eyes, so it does not depend on whether the
    camera image is mirrored.
    """
    eye_dx = float(face[6] - face[4]) or 1.0
    return float((face[8] - (face[4] + face[6]) / 2) / eye_dx)


def analyse(image: np.ndarray, *, enrolment: bool = False, require_frontal: bool = True) -> FaceAnalysis:
    """Finds exactly one usable face and returns its signature.

    Raises FaceImageError with a short reason when the image is unusable.
    """
    detector, recognizer = _models()
    h, w = image.shape[:2]
    original = image
    # A dim picture is brightened BEFORE detection too: in a dark room the
    # face detector itself misses the face, and blur is over-reported.
    overall = float(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).mean())
    if overall < NORMALISE_BELOW:
        image = brighten(image, overall)
    with _lock:
        detector.setInputSize((w, h))
        _, faces = detector.detect(image)
    faces = [] if faces is None else list(faces)
    if not faces:
        raise FaceImageError("No face was found. Face the camera in good light.")
    if len(faces) > 1:
        raise FaceImageError("More than one face was found. Only the student should be in view.")
    face = faces[0]

    face_width = int(face[2])
    if face_width < (MIN_ENROL_FACE_WIDTH_PX if enrolment else MIN_FACE_WIDTH_PX):
        raise FaceImageError("The face is too small. Move closer to the camera.")
    yaw = _signed_yaw(face)
    if require_frontal and abs(yaw) > MAX_YAW_RATIO:
        raise FaceImageError("Look straight at the camera.")

    x, y, fw, fh = (max(0, int(v)) for v in face[:4])
    crop = cv2.cvtColor(image[y : y + fh, x : x + fw], cv2.COLOR_BGR2GRAY)
    if crop.size == 0:
        raise FaceImageError("No face was found. Face the camera in good light.")
    sharpness = float(cv2.Laplacian(crop, cv2.CV_64F).var())
    # Too-dark is judged on the face as the camera actually saw it.
    brightness = float(cv2.cvtColor(original[y : y + fh, x : x + fw], cv2.COLOR_BGR2GRAY).mean())
    if brightness < MIN_BRIGHTNESS:
        raise FaceImageError("The image is too dark. Add more light on the face.")
    if brightness > MAX_BRIGHTNESS:
        raise FaceImageError("The image is too bright. Avoid strong light behind or on the face.")
    if sharpness < MIN_SHARPNESS:
        raise FaceImageError("The image is blurred. Hold still and try again.")

    # Bring the face itself to a normal level for matching.
    face_level = float(crop.mean())
    if face_level < NORMALISE_BELOW:
        image = brighten(image, face_level)
    with _lock:
        aligned = recognizer.alignCrop(image, face)
        embedding = recognizer.feature(aligned).astype(np.float32).reshape(1, EMBEDDING_SIZE)

    quality = min(1.0, face_width / 250) * 0.5 + min(1.0, sharpness / 300) * 0.5
    return FaceAnalysis(embedding, face_width, sharpness, brightness, round(quality, 2), round(yaw, 3))


def brighten(image: np.ndarray, level: float, target: float = NORMALISE_TARGET) -> np.ndarray:
    """Linearly brightens a dim image so a region at `level` reaches about
    `target` (at most x4). Linear scaling keeps the face's shape cues intact;
    tested on real photos, a gamma curve made the face detector miss faces
    while linear scaling found every one and matched at 0.98."""
    gain = min(MAX_GAIN, target / max(level, 1.0))
    if gain <= 1.0:
        return image
    return cv2.convertScaleAbs(image, alpha=gain, beta=0)


def similarity(a: np.ndarray, b: np.ndarray) -> float:
    a = a.reshape(-1).astype(np.float32)
    b = b.reshape(-1).astype(np.float32)
    denom = float(np.linalg.norm(a) * np.linalg.norm(b)) or 1.0
    return float(np.dot(a, b) / denom)


def decide(scores: list[float]) -> MatchResult:
    score = float(statistics.median(scores))
    if score >= settings.face_match_threshold:
        result = "verified"
    elif score >= settings.face_retry_threshold:
        result = "retry"
    else:
        result = "not_verified"
    return MatchResult(result, round(score, 4), len(scores))


# --- Signature storage: encrypted at rest with a key derived from SECRET_KEY.
# Changing SECRET_KEY makes stored signatures unreadable; students are then
# simply re-enrolled by uploading their photo again.

def _fernet() -> Fernet:
    digest = hashlib.sha256(b"exam-nigahban:face-embedding:" + settings.secret_key.encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_embedding(embedding: np.ndarray) -> bytes:
    return _fernet().encrypt(embedding.astype(np.float32).tobytes())


def decrypt_embedding(token: bytes) -> np.ndarray:
    try:
        raw = _fernet().decrypt(token)
    except InvalidToken as exc:
        raise RuntimeError("Stored face signature cannot be read (was SECRET_KEY changed?)") from exc
    return np.frombuffer(raw, dtype=np.float32).reshape(1, EMBEDDING_SIZE)


# --- Liveness ------------------------------------------------------------------


def liveness_problem(turns: dict[str, "FaceAnalysis"], anchor: np.ndarray) -> str | None:
    """Checks the two requested head turns. Returns a reason, or None if live.

    A printed photo or a still image cannot turn its head: both turns must
    be clear, to opposite sides, and show the same person as `anchor` (the
    straight-on frame of this same check, not the enrolled photo -- whether
    that person is the enrolled student is decided separately).
    """
    left, right = turns.get("left"), turns.get("right")
    if left is None or right is None:
        return "Both head turns are needed. Follow the prompts and try again."
    for frame in (left, right):
        if abs(frame.yaw) < TURN_MIN_YAW:
            return "Turn your head a little more to each side when asked, then try again."
    if (left.yaw > 0) == (right.yaw > 0):
        return "Turn your head to one side and then to the other, as asked."
    for frame in (left, right):
        if similarity(anchor, frame.embedding) < TURN_MIN_SIMILARITY:
            return "The same person must stay in view during the whole check."
    return None


# --- Challenge: random order of head turns, signed so it cannot be forged ------


def _sign(payload: bytes) -> str:
    key = hashlib.sha256(b"exam-nigahban:identity-challenge:" + settings.secret_key.encode()).digest()
    return base64.urlsafe_b64encode(hmac.new(key, payload, hashlib.sha256).digest()).decode().rstrip("=")


def make_challenge(student_id: int, exam_id: int) -> tuple[str, list[str], int]:
    steps = ["left", "right"]
    random.shuffle(steps)
    expires = int(time.time()) + CHALLENGE_TTL_SECONDS
    body = json.dumps({"s": student_id, "e": exam_id, "t": steps, "x": expires}, separators=(",", ":")).encode()
    token = base64.urlsafe_b64encode(body).decode().rstrip("=") + "." + _sign(body)
    return token, steps, expires


def read_challenge(token: str, student_id: int, exam_id: int) -> list[str]:
    """Returns the challenge's steps, or raises FaceImageError if invalid."""
    try:
        encoded, signature = token.split(".", 1)
        body = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
        data = json.loads(body)
    except (ValueError, json.JSONDecodeError) as exc:
        raise FaceImageError("The check could not be verified. Please start again.") from exc
    if not hmac.compare_digest(signature, _sign(body)):
        raise FaceImageError("The check could not be verified. Please start again.")
    if data.get("s") != student_id or data.get("e") != exam_id:
        raise FaceImageError("The check could not be verified. Please start again.")
    if int(data.get("x", 0)) < time.time():
        raise FaceImageError("The check took too long. Please start again.")
    return list(data["t"])

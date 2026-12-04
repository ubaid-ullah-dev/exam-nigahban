// When the student sees the full-screen violation warning. Pure and
// framework-free, so the timing rules can be unit-tested with plain numbers.
//
// Rules:
//   - The warning shows for VIOLATION_ALERT_DURATION_MS.
//   - A violation that arrives while it is showing is still recorded (the
//     caller already sent it to the server) but does not restart or extend
//     the warning.
//   - After a warning ends there is a VIOLATION_ALERT_COOLDOWN_MS quiet
//     period, so back-to-back violations can never chain-block the exam.

import { VIOLATION_ALERT_COOLDOWN_MS, VIOLATION_ALERT_DURATION_MS } from './constants'

export function createViolationAlertGate({
  durationMs = VIOLATION_ALERT_DURATION_MS,
  cooldownMs = VIOLATION_ALERT_COOLDOWN_MS,
} = {}) {
  let nextAllowedAtMs = -Infinity

  /** @returns {boolean} whether a warning should start now */
  function tryStart(nowMs) {
    if (nowMs < nextAllowedAtMs) return false
    nextAllowedAtMs = nowMs + durationMs + cooldownMs
    return true
  }

  function reset() {
    nextAllowedAtMs = -Infinity
  }

  return { tryStart, reset }
}

// What the student is told, in plain words. Kept separate from the admin
// labels (utils/monitoringStatus.js) because it speaks to the student.
const REASONS = {
  HEAD_LEFT: 'Head turned left',
  HEAD_RIGHT: 'Head turned right',
  HEAD_UP: 'Looking up',
  HEAD_DOWN: 'Looking down',
  LOOKING_AWAY: 'Looking away',
  FACE_ABSENT: 'Face not visible',
  MULTIPLE_FACES: 'More than one person',
  MOBILE_PHONE: 'Mobile phone detected',
  LEFT_EXAM_SCREEN: 'Left the exam screen',
  SCREEN_SHARE_STOPPED: 'Screen sharing stopped',
  GAZE_DOWN: 'Eyes looking down',
  GAZE_LEFT: 'Eyes looking left',
  GAZE_RIGHT: 'Eyes looking right',
}

export function violationReason(eventType) {
  return REASONS[eventType] || 'Exam rule broken'
}

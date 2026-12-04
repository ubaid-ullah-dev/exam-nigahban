// Time left to start the exam after a successful identity check (the
// server allows a few minutes; see backend VERIFIED_FOR). Pure.

export function verificationTimeLeft(untilMs, nowMs = Date.now()) {
  if (!untilMs) return null
  const seconds = Math.max(0, Math.ceil((untilMs - nowMs) / 1000))
  const minutes = Math.floor(seconds / 60)
  return {
    seconds,
    expired: seconds === 0,
    label: `${minutes}:${String(seconds % 60).padStart(2, '0')}`,
  }
}

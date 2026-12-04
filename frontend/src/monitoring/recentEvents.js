// When each violation type was last reported on this exam page, so the
// eye-gaze engine can skip a moment another engine already reported (head
// down, looking away, a phone in view) instead of recording it twice.
// Times use performance.now(), the same clock as the detection loops.

const lastReportedMs = new Map()

// The reports that already cover what an off-screen gaze would show.
const COVERS_GAZE = ['HEAD_LEFT', 'HEAD_RIGHT', 'HEAD_UP', 'HEAD_DOWN', 'LOOKING_AWAY', 'MOBILE_PHONE']

export function markReported(eventType, nowMs = performance.now()) {
  lastReportedMs.set(eventType, nowMs)
}

/** True if a head-pose or phone violation was reported within windowMs. */
export function gazeAlreadyCovered(nowMs, windowMs) {
  return COVERS_GAZE.some((type) => nowMs - (lastReportedMs.get(type) ?? -Infinity) <= windowMs)
}

export function clearReported() {
  lastReportedMs.clear()
}

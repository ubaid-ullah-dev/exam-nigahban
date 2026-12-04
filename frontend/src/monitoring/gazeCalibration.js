// Personal screen calibration for eye gaze (Phase G3). Pure: numbers in,
// zones out.
//
// On the System check page the student looks at five dots (centre and the
// four screen corners). Where their gaze lands for each corner shows where
// THIS screen ends for THIS student and camera. The gaze zones are then set
// from those edges instead of the defaults:
//   edge zone (ignored) starts just past the screen edge,
//   off-screen starts a clear margin beyond it.
// Every value is clamped so a careless or failed calibration can never make
// detection unreasonably strict or switch it off. Invalid calibration
// returns null and the defaults (GAZE_ZONES_DEG) stay in use.

import { GAZE_CALIBRATION } from './constants'

export const CALIBRATION_TARGETS = ['center', 'top-left', 'top-right', 'bottom-right', 'bottom-left']

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

/**
 * @param {Object<string, Array<{yawDeg: number, pitchDeg: number}>>} samples
 *   gaze readings per target (combined head + eyes, from straight ahead)
 * @returns {{zones: object, edges: object} | null} null when unusable
 */
export function zonesFromCalibration(samples, cfg = GAZE_CALIBRATION) {
  const point = {}
  for (const target of CALIBRATION_TARGETS) {
    const list = samples?.[target] || []
    if (list.length < cfg.minSamplesPerTarget) return null
    point[target] = {
      yawDeg: median(list.map((s) => s.yawDeg)),
      pitchDeg: median(list.map((s) => s.pitchDeg)),
    }
  }

  const leftEdge = (point['top-left'].yawDeg + point['bottom-left'].yawDeg) / 2
  const rightEdge = (point['top-right'].yawDeg + point['bottom-right'].yawDeg) / 2
  const topEdge = (point['top-left'].pitchDeg + point['top-right'].pitchDeg) / 2
  const bottomEdge = (point['bottom-left'].pitchDeg + point['bottom-right'].pitchDeg) / 2

  // The eyes must clearly have moved between the dots, in the right
  // directions; otherwise the student did not follow them.
  if (rightEdge - leftEdge < cfg.minSpreadYawDeg) return null
  if (topEdge - bottomEdge < cfg.minSpreadPitchDeg) return null

  const sideEdge = Math.max(Math.abs(leftEdge), Math.abs(rightEdge))
  const sideBuffer = clamp(sideEdge + cfg.bufferMarginDeg, cfg.sideBufferRange[0], cfg.sideBufferRange[1])
  const sideOff = Math.max(
    clamp(sideEdge + cfg.offMarginSideDeg, cfg.sideOffRange[0], cfg.sideOffRange[1]),
    sideBuffer + cfg.minBufferWidthDeg,
  )
  const downBuffer = clamp(bottomEdge - cfg.bufferMarginDeg, cfg.downBufferRange[0], cfg.downBufferRange[1])
  const downOff = Math.min(
    clamp(bottomEdge - cfg.offMarginDownDeg, cfg.downOffRange[0], cfg.downOffRange[1]),
    downBuffer - cfg.minBufferWidthDeg,
  )

  const round = (v) => Math.round(v * 10) / 10
  return {
    zones: { downBuffer: round(downBuffer), downOff: round(downOff), sideBuffer: round(sideBuffer), sideOff: round(sideOff) },
    edges: { left: round(leftEdge), right: round(rightEdge), top: round(topEdge), bottom: round(bottomEdge) },
  }
}

// The result is kept for this browser tab only, per exam, so the exam page
// opened next can use it. Never sent anywhere.
const storageKey = (examId) => `nigahban.gazeCalibration.${examId}`

export function saveCalibration(examId, result) {
  try {
    sessionStorage.setItem(storageKey(examId), JSON.stringify({ ...result, savedAt: Date.now() }))
  } catch {
    // Storage unavailable: the exam simply uses the default zones.
  }
}

export function loadCalibration(examId) {
  try {
    const raw = sessionStorage.getItem(storageKey(examId))
    const parsed = raw ? JSON.parse(raw) : null
    return parsed?.zones ? parsed : null
  } catch {
    return null
  }
}

// Turns raw per-frame yaw/pitch into a stable head-pose label. Pure and
// framework-free, so it can be unit-tested with plain numbers.
//
// Three steps make the label accurate and quick without being trigger-happy:
//
// 1. Personal baseline. Cameras sit at different heights and angles, so a
//    student looking straight at the screen is rarely at exactly 0 deg. The
//    first seconds of the exam set each student's own "straight ahead"
//    (median of the frames), and every turn is measured from there. The
//    baseline then follows slow posture changes, but only from frames that
//    already read as centred, and it is capped so it can never drift far
//    enough to hide a real turn.
// 2. Smoothing. A light moving average removes landmark jitter (about one
//    frame of lag, ~0.2 s), so a held turn does not flicker in and out.
// 3. Hysteresis. A turn starts at the full threshold but only ends once the
//    head comes back a few degrees past it, so a head held right at the edge
//    is not counted as many short turns.

import {
  HEAD_POSE_ANGLE_THRESHOLD_DEG,
  LOOKING_AWAY_ANGLE_THRESHOLD_DEG,
  POSE_BASELINE_ADAPT_RATE,
  POSE_BASELINE_MAX_DEG,
  POSE_CALIBRATION_FRAMES,
  POSE_HYSTERESIS_DEG,
  POSE_SMOOTHING_ALPHA,
} from './constants'
import { classifyHeadPose } from './headPose'

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function clamp(value, limit) {
  return Math.max(-limit, Math.min(limit, value))
}

// Thresholds eased by the hysteresis margin for the label already held, so
// that label is kept until the head is clearly back.
export function thresholdsFor(previousLabel, base = HEAD_POSE_ANGLE_THRESHOLD_DEG, margin = POSE_HYSTERESIS_DEG) {
  const t = { ...base }
  if (previousLabel === 'HEAD_LEFT') t.yawLeft += margin
  if (previousLabel === 'HEAD_RIGHT') t.yawRight -= margin
  if (previousLabel === 'HEAD_UP') t.pitchUp -= margin
  if (previousLabel === 'HEAD_DOWN') t.pitchDown += margin
  return t
}

export function createPoseTracker({
  thresholds = HEAD_POSE_ANGLE_THRESHOLD_DEG,
  lookingAwayThresholds = LOOKING_AWAY_ANGLE_THRESHOLD_DEG,
  smoothingAlpha = POSE_SMOOTHING_ALPHA,
  hysteresisDeg = POSE_HYSTERESIS_DEG,
  calibrationFrames = POSE_CALIBRATION_FRAMES,
  baselineMaxDeg = POSE_BASELINE_MAX_DEG,
  baselineAdaptRate = POSE_BASELINE_ADAPT_RATE,
} = {}) {
  let baseline = { yawDeg: 0, pitchDeg: 0 }
  let calibrated = false
  let samples = []
  let smoothed = null
  let label = 'CENTER'

  /**
   * Feed one frame's raw angles for a single detected face.
   * @returns {{label: string, yawDeg: number, pitchDeg: number, calibrated: boolean}}
   *   label plus the smoothed angles relative to the student's baseline.
   */
  function update({ yawDeg, pitchDeg }) {
    smoothed = smoothed
      ? {
          yawDeg: smoothed.yawDeg + smoothingAlpha * (yawDeg - smoothed.yawDeg),
          pitchDeg: smoothed.pitchDeg + smoothingAlpha * (pitchDeg - smoothed.pitchDeg),
        }
      : { yawDeg, pitchDeg }

    if (!calibrated) {
      // Only near-frontal frames say where "straight ahead" is.
      if (Math.abs(yawDeg) < lookingAwayThresholds.yaw && Math.abs(pitchDeg) < lookingAwayThresholds.pitch) {
        samples.push({ yawDeg, pitchDeg })
      }
      if (samples.length >= calibrationFrames) {
        baseline = {
          yawDeg: clamp(median(samples.map((s) => s.yawDeg)), baselineMaxDeg),
          pitchDeg: clamp(median(samples.map((s) => s.pitchDeg)), baselineMaxDeg),
        }
        calibrated = true
        samples = []
      }
    }

    const relative = {
      yawDeg: smoothed.yawDeg - baseline.yawDeg,
      pitchDeg: smoothed.pitchDeg - baseline.pitchDeg,
    }
    label = classifyHeadPose(relative, thresholdsFor(label, thresholds, hysteresisDeg), lookingAwayThresholds)

    if (calibrated && label === 'CENTER' && baselineAdaptRate > 0) {
      baseline = {
        yawDeg: clamp(baseline.yawDeg + baselineAdaptRate * relative.yawDeg, baselineMaxDeg),
        pitchDeg: clamp(baseline.pitchDeg + baselineAdaptRate * relative.pitchDeg, baselineMaxDeg),
      }
    }

    return { label, ...relative, calibrated }
  }

  // The face was lost (none or several): the next face starts fresh, so the
  // old smoothed angles and held label cannot leak into it. The baseline is
  // kept -- it belongs to the student and the camera, not the frame.
  function lose() {
    smoothed = null
    label = 'CENTER'
  }

  function reset() {
    baseline = { yawDeg: 0, pitchDeg: 0 }
    calibrated = false
    samples = []
    lose()
  }

  return { update, lose, reset, getBaseline: () => ({ ...baseline }) }
}

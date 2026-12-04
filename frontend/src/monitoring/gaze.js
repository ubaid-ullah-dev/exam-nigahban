// Eye-gaze estimation (Phase G1). Pure and framework-free: plain numbers in,
// plain numbers out, so every rule can be unit-tested.
//
// Gaze = head direction + eye-in-head direction.
//   - Head direction comes from the pose tracker (poseTracker.js), already
//     measured from the student's own straight-ahead position.
//   - Eye-in-head direction comes from MediaPipe's eye blendshapes
//     (eyeLookUp/Down/In/Out, per eye), converted to approximate degrees.
//
// Each frame first passes a QUALITY GATE. A frame that is too dark, where
// the eyes are too small, the head is turned too far for the eyes to be
// read, or the student is blinking, is UNKNOWN: it never counts towards a
// violation and never resets one in progress. A poor camera therefore
// produces silence, not false alarms.
//
// G1 only measures and shows gaze (calibration readout). The rule engine
// that turns gaze into violations is Phase G2.

import {
  GAZE_BLINK_THRESHOLD,
  GAZE_EYE_PITCH_RANGE_DEG,
  GAZE_EYE_YAW_RANGE_DEG,
  GAZE_EYE_YAW_SIGN,
  GAZE_MAX_HEAD_YAW_DEG,
  GAZE_MIN_BRIGHTNESS,
  GAZE_MIN_EYE_WIDTH_PX,
  GAZE_SMOOTHING_ALPHA,
  GAZE_ZONES_DEG,
} from './constants'

// MediaPipe face-mesh landmark indices for the eye corners.
const LEFT_EYE_CORNERS = [33, 133]
const RIGHT_EYE_CORNERS = [362, 263]

/** MediaPipe categories -> { blendshapeName: score }. */
export function blendshapeScores(categories) {
  const scores = {}
  for (const c of categories || []) scores[c.categoryName] = c.score
  return scores
}

/**
 * Eye-in-head direction in approximate degrees.
 * yaw: positive = towards the student's right (same convention as head yaw;
 * GAZE_EYE_YAW_SIGN flips it if calibration shows otherwise).
 * pitch: positive = up, negative = down.
 */
export function eyeAnglesFromBlendshapes(s) {
  const v = (name) => s[name] ?? 0
  const towardsRight = (v('eyeLookInLeft') + v('eyeLookOutRight')) / 2
  const towardsLeft = (v('eyeLookOutLeft') + v('eyeLookInRight')) / 2
  const up = (v('eyeLookUpLeft') + v('eyeLookUpRight')) / 2
  const down = (v('eyeLookDownLeft') + v('eyeLookDownRight')) / 2
  return {
    eyeYawDeg: GAZE_EYE_YAW_SIGN * (towardsRight - towardsLeft) * GAZE_EYE_YAW_RANGE_DEG,
    eyePitchDeg: (up - down) * GAZE_EYE_PITCH_RANGE_DEG,
  }
}

export function isBlinking(s, threshold = GAZE_BLINK_THRESHOLD) {
  return (s.eyeBlinkLeft ?? 0) >= threshold && (s.eyeBlinkRight ?? 0) >= threshold
}

/** Width in pixels of the smaller eye (corner to corner). */
export function eyeWidthPx(landmarks, videoWidth, videoHeight) {
  if (!landmarks || landmarks.length < 364) return 0
  const width = ([a, b]) => {
    const dx = (landmarks[a].x - landmarks[b].x) * videoWidth
    const dy = (landmarks[a].y - landmarks[b].y) * videoHeight
    return Math.hypot(dx, dy)
  }
  return Math.min(width(LEFT_EYE_CORNERS), width(RIGHT_EYE_CORNERS))
}

/**
 * Quality gate for one frame.
 * @returns {string|null} the reason the eyes cannot be trusted, or null.
 */
export function gazeQualityIssue({ eyeWidth, headYawDeg, brightness }, limits = {}) {
  const {
    minEyeWidth = GAZE_MIN_EYE_WIDTH_PX,
    maxHeadYaw = GAZE_MAX_HEAD_YAW_DEG,
    minBrightness = GAZE_MIN_BRIGHTNESS,
  } = limits
  if (brightness != null && brightness < minBrightness) return 'too-dark'
  if (eyeWidth < minEyeWidth) return 'eyes-too-small'
  if (Math.abs(headYawDeg) > maxHeadYaw) return 'head-turned'
  return null
}

/**
 * Zone of a combined gaze direction.
 * vertical: 'screen' | 'buffer-down' | 'off-down'
 * horizontal: 'screen' | 'buffer-left' | 'buffer-right' | 'off-left' | 'off-right'
 * label: the single most important result -- 'SCREEN', 'EDGE' (buffer:
 * screen edges, keyboard, thinking; never counted) or 'OFF_DOWN' /
 * 'OFF_LEFT' / 'OFF_RIGHT'.
 */
export function classifyGazeZone({ yawDeg, pitchDeg }, zones = GAZE_ZONES_DEG) {
  const vertical =
    pitchDeg <= zones.downOff ? 'off-down' : pitchDeg <= zones.downBuffer ? 'buffer-down' : 'screen'
  const side = yawDeg < 0 ? 'left' : 'right'
  const absYaw = Math.abs(yawDeg)
  const horizontal = absYaw >= zones.sideOff ? `off-${side}` : absYaw >= zones.sideBuffer ? `buffer-${side}` : 'screen'

  let label = 'SCREEN'
  if (vertical === 'off-down') label = 'OFF_DOWN'
  else if (horizontal === 'off-left') label = 'OFF_LEFT'
  else if (horizontal === 'off-right') label = 'OFF_RIGHT'
  else if (vertical !== 'screen' || horizontal !== 'screen') label = 'EDGE'
  return { vertical, horizontal, label }
}

/**
 * Stateful gaze tracker: quality gate -> eye angles -> smoothing -> zone.
 * Kept separate from the head-pose tracker so it can never change the
 * existing head-pose rules.
 */
export function createGazeTracker({ smoothingAlpha = GAZE_SMOOTHING_ALPHA, zones = GAZE_ZONES_DEG } = {}) {
  let smoothed = null
  let activeZones = zones

  /**
   * @param {object} frame
   * @param {number} frame.headYawDeg   - head yaw relative to the baseline
   * @param {number} frame.headPitchDeg - head pitch relative to the baseline
   * @param {object} frame.blendshapes  - { name: score }
   * @param {number} frame.eyeWidth     - px
   * @param {number|null} frame.brightness - 0-255 mean luma, or null if not measured
   */
  function update({ headYawDeg, headPitchDeg, blendshapes, eyeWidth, brightness }) {
    const issue = gazeQualityIssue({ eyeWidth, headYawDeg, brightness })
    const blinking = isBlinking(blendshapes)
    const eye = eyeAnglesFromBlendshapes(blendshapes)

    if (issue || blinking) {
      // Unknown frame: keep the last smoothed gaze so a blink or a dark
      // moment does not restart anything.
      return {
        label: 'UNKNOWN',
        reason: issue || 'blink',
        ...eye,
        gazeYawDeg: smoothed?.yawDeg ?? null,
        gazePitchDeg: smoothed?.pitchDeg ?? null,
      }
    }

    const raw = { yawDeg: headYawDeg + eye.eyeYawDeg, pitchDeg: headPitchDeg + eye.eyePitchDeg }
    smoothed = smoothed
      ? {
          yawDeg: smoothed.yawDeg + smoothingAlpha * (raw.yawDeg - smoothed.yawDeg),
          pitchDeg: smoothed.pitchDeg + smoothingAlpha * (raw.pitchDeg - smoothed.pitchDeg),
        }
      : raw

    const zone = classifyGazeZone(smoothed, activeZones)
    return {
      zones: activeZones,
      label: zone.label,
      reason: null,
      vertical: zone.vertical,
      horizontal: zone.horizontal,
      ...eye,
      gazeYawDeg: smoothed.yawDeg,
      gazePitchDeg: smoothed.pitchDeg,
    }
  }

  function reset() {
    smoothed = null
  }

  // Personal zones from the screen calibration (gazeCalibration.js), or
  // null to go back to the defaults.
  function setZones(next) {
    activeZones = next || zones
  }

  return { update, reset, setZones }
}

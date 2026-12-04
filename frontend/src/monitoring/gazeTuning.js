// Gaze tuning assistant (Phase G5). Pure: recorded readings in, suggested
// zone limits out.
//
// Staff record a few seconds of each situation on a real exam computer.
// The suggestion places:
//   - the ignored edge zone just past the largest NORMAL look (screen
//     bottom, keyboard, screen edges), and
//   - "off screen" between that and the smallest CHEATING look (phone in
//     the lap, neighbour's desk), keeping a safety margin on the normal side.
// If normal and cheating looks overlap on this setup, it says so instead of
// guessing -- usually the camera position needs changing.

import { GAZE_CALIBRATION } from './constants'

export const TUNING_SCENARIOS = [
  { id: 'center', label: 'Middle of the screen', hint: 'Look at the centre of the screen.' },
  { id: 'screen_bottom', label: 'Bottom of the screen', hint: 'Read the bottom line of the screen.' },
  { id: 'keyboard', label: 'Keyboard', hint: 'Look down at the keyboard as when typing.' },
  { id: 'phone_lap', label: 'Phone in the lap', hint: 'Hold a phone in your lap, below the camera, and read it.' },
  { id: 'screen_left', label: 'Left edge of the screen', hint: 'Look at the left edge of the screen.' },
  { id: 'screen_right', label: 'Right edge of the screen', hint: 'Look at the right edge of the screen.' },
  { id: 'far_left', label: "Neighbour's desk (left)", hint: 'Look at the desk or screen to your left.' },
  { id: 'far_right', label: "Neighbour's desk (right)", hint: 'Look at the desk or screen to your right.' },
]

export const MIN_SAMPLES = 8

function percentile(values, p) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))))
  return sorted[index]
}

const round = (v) => Math.round(v * 10) / 10
const clamp = (v, [min, max]) => Math.min(max, Math.max(min, v))

function values(samples, ids, key, transform = (v) => v) {
  return ids.flatMap((id) => (samples[id] || []).map((s) => transform(s[key])))
}

function hasEnough(samples, ids) {
  return ids.every((id) => (samples[id] || []).length >= MIN_SAMPLES)
}

/**
 * Split one axis: the largest normal value and the smallest cheating value
 * (both as positive distances from straight ahead).
 */
function splitAxis(normal, cheating, margin, offMin, ranges) {
  const normalMax = percentile(normal, 95)
  const cheatMin = percentile(cheating, 10)
  const buffer = clamp(normalMax + margin, ranges.buffer)
  if (cheatMin <= normalMax + margin) {
    return { ok: false, normalMax: round(normalMax), cheatMin: round(cheatMin) }
  }
  // Off-screen in the middle of the gap, never closer than offMin to the
  // edge zone, and never past the smallest cheating look.
  const off = clamp(Math.min(cheatMin - 1, Math.max((normalMax + cheatMin) / 2, buffer + offMin)), ranges.off)
  return { ok: true, normalMax: round(normalMax), cheatMin: round(cheatMin), buffer: round(buffer), off: round(off) }
}

/**
 * Checks that eyes and head agree on left/right while looking far aside.
 * If they consistently disagree, GAZE_EYE_YAW_SIGN should be flipped.
 */
export function eyeSignLooksFlipped(samples) {
  const aside = [...(samples.far_left || []), ...(samples.far_right || [])].filter(
    (s) => Math.abs(s.headYawDeg) >= 5 && Math.abs(s.eyeYawDeg) >= 3,
  )
  if (aside.length < MIN_SAMPLES) return null
  const disagree = aside.filter((s) => Math.sign(s.headYawDeg) !== Math.sign(s.eyeYawDeg)).length
  return disagree / aside.length > 0.7
}

/**
 * @param {Object<string, Array<{yawDeg, pitchDeg, headYawDeg, eyeYawDeg}>>} samples
 * @returns {{down: object|null, side: object|null, zones: object|null, flippedEyes: boolean|null, problems: string[]}}
 */
export function suggestZones(samples, cfg = GAZE_CALIBRATION) {
  const problems = []
  let down = null
  let side = null

  if (hasEnough(samples, ['screen_bottom', 'keyboard', 'phone_lap'])) {
    down = splitAxis(
      values(samples, ['screen_bottom', 'keyboard'], 'pitchDeg', (v) => -v),
      values(samples, ['phone_lap'], 'pitchDeg', (v) => -v),
      cfg.bufferMarginDeg,
      cfg.minBufferWidthDeg,
      { buffer: [-cfg.downBufferRange[1], -cfg.downBufferRange[0]], off: [-cfg.downOffRange[1], -cfg.downOffRange[0]] },
    )
    if (!down.ok) {
      problems.push(
        `Looking down at the phone (${down.cheatMin}°) is not clearly below normal looks down (${down.normalMax}°). ` +
          'Raise the camera to the top of the screen or sit a little further back, then record again.',
      )
    }
  }

  if (hasEnough(samples, ['screen_left', 'screen_right', 'far_left', 'far_right'])) {
    side = splitAxis(
      values(samples, ['screen_left', 'screen_right'], 'yawDeg', Math.abs),
      values(samples, ['far_left', 'far_right'], 'yawDeg', Math.abs),
      cfg.bufferMarginDeg,
      cfg.minBufferWidthDeg,
      { buffer: cfg.sideBufferRange, off: cfg.sideOffRange },
    )
    if (!side.ok) {
      problems.push(
        `Looking at the neighbour's desk (${side.cheatMin}°) is not clearly further than the screen edges (${side.normalMax}°). ` +
          'Centre the camera above the screen, then record again.',
      )
    }
  }

  const zones =
    down?.ok && side?.ok
      ? { downBuffer: -down.buffer, downOff: -down.off, sideBuffer: side.buffer, sideOff: side.off }
      : null

  return { down, side, zones, flippedEyes: eyeSignLooksFlipped(samples), problems }
}

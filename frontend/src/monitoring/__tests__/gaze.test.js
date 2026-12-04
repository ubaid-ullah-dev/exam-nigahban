import { describe, expect, it } from 'vitest'
import {
  blendshapeScores,
  classifyGazeZone,
  createGazeTracker,
  eyeAnglesFromBlendshapes,
  eyeWidthPx,
  gazeQualityIssue,
  isBlinking,
} from '../gaze'

const ZONES = { downBuffer: -12, downOff: -20, sideBuffer: 18, sideOff: 30 }
const GOOD = { eyeWidth: 40, brightness: 120 }

describe('blendshapeScores', () => {
  it('maps MediaPipe categories to a name -> score object', () => {
    expect(
      blendshapeScores([
        { categoryName: 'eyeBlinkLeft', score: 0.1 },
        { categoryName: 'eyeLookDownLeft', score: 0.7 },
      ]),
    ).toEqual({ eyeBlinkLeft: 0.1, eyeLookDownLeft: 0.7 })
    expect(blendshapeScores(null)).toEqual({})
  })
})

describe('eyeAnglesFromBlendshapes', () => {
  it('reads eyes looking down as a negative pitch', () => {
    const { eyePitchDeg } = eyeAnglesFromBlendshapes({ eyeLookDownLeft: 0.8, eyeLookDownRight: 0.8 })
    expect(eyePitchDeg).toBeCloseTo(-20)
  })

  it('reads both eyes turned to the student right as a positive yaw', () => {
    const { eyeYawDeg } = eyeAnglesFromBlendshapes({ eyeLookInLeft: 0.6, eyeLookOutRight: 0.6 })
    expect(eyeYawDeg).toBeCloseTo(18)
  })

  it('reads both eyes turned to the student left as a negative yaw', () => {
    const { eyeYawDeg } = eyeAnglesFromBlendshapes({ eyeLookOutLeft: 0.6, eyeLookInRight: 0.6 })
    expect(eyeYawDeg).toBeCloseTo(-18)
  })

  it('is straight ahead with no eye movement', () => {
    expect(eyeAnglesFromBlendshapes({})).toEqual({ eyeYawDeg: 0, eyePitchDeg: 0 })
  })
})

describe('isBlinking', () => {
  it('needs both eyes closed', () => {
    expect(isBlinking({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 })).toBe(true)
    expect(isBlinking({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.2 })).toBe(false)
    // Looking down half-closes the lids; that is not a blink.
    expect(isBlinking({ eyeBlinkLeft: 0.4, eyeBlinkRight: 0.45 })).toBe(false)
  })
})

describe('eyeWidthPx', () => {
  it('returns the smaller eye width in pixels', () => {
    const lm = Array.from({ length: 478 }, () => ({ x: 0, y: 0 }))
    lm[33] = { x: 0.4, y: 0.5 }
    lm[133] = { x: 0.45, y: 0.5 }
    lm[362] = { x: 0.55, y: 0.5 }
    lm[263] = { x: 0.62, y: 0.5 }
    expect(eyeWidthPx(lm, 640, 480)).toBeCloseTo(32)
    expect(eyeWidthPx(null, 640, 480)).toBe(0)
  })
})

describe('gazeQualityIssue', () => {
  it('passes a clear frame', () => {
    expect(gazeQualityIssue({ eyeWidth: 30, headYawDeg: 5, brightness: 100 })).toBeNull()
  })

  it('rejects dark, small or turned faces', () => {
    expect(gazeQualityIssue({ eyeWidth: 30, headYawDeg: 0, brightness: 20 })).toBe('too-dark')
    expect(gazeQualityIssue({ eyeWidth: 10, headYawDeg: 0, brightness: 100 })).toBe('eyes-too-small')
    expect(gazeQualityIssue({ eyeWidth: 30, headYawDeg: 50, brightness: 100 })).toBe('head-turned')
  })

  it('does not block on unknown brightness', () => {
    expect(gazeQualityIssue({ eyeWidth: 30, headYawDeg: 0, brightness: null })).toBeNull()
  })
})

describe('classifyGazeZone', () => {
  it('keeps reading the screen and its edges out of the off-screen zone', () => {
    expect(classifyGazeZone({ yawDeg: 5, pitchDeg: -5 }, ZONES).label).toBe('SCREEN')
    // Bottom of the screen / keyboard glance.
    expect(classifyGazeZone({ yawDeg: 0, pitchDeg: -15 }, ZONES).label).toBe('EDGE')
    // Screen corner.
    expect(classifyGazeZone({ yawDeg: 22, pitchDeg: 0 }, ZONES).label).toBe('EDGE')
  })

  it('marks clearly off-screen looks', () => {
    expect(classifyGazeZone({ yawDeg: 0, pitchDeg: -25 }, ZONES).label).toBe('OFF_DOWN')
    expect(classifyGazeZone({ yawDeg: -35, pitchDeg: 0 }, ZONES).label).toBe('OFF_LEFT')
    expect(classifyGazeZone({ yawDeg: 35, pitchDeg: 0 }, ZONES).label).toBe('OFF_RIGHT')
  })

  it('treats down as the stronger signal when both are off', () => {
    expect(classifyGazeZone({ yawDeg: 35, pitchDeg: -25 }, ZONES).label).toBe('OFF_DOWN')
  })
})

describe('createGazeTracker', () => {
  const look = (tracker, eyes, head = { headYawDeg: 0, headPitchDeg: 0 }, quality = GOOD, times = 1) => {
    let r
    for (let i = 0; i < times; i += 1) r = tracker.update({ ...head, blendshapes: eyes, ...quality })
    return r
  }

  it('combines head and eyes: a small head tilt plus eyes down is off-screen down', () => {
    const tracker = createGazeTracker({ zones: ZONES })
    const r = look(tracker, { eyeLookDownLeft: 0.6, eyeLookDownRight: 0.6 }, { headYawDeg: 0, headPitchDeg: -8 }, GOOD, 4)
    // -8 head + -15 eyes = -23
    expect(r.label).toBe('OFF_DOWN')
    expect(r.gazePitchDeg).toBeLessThan(-20)
  })

  it('eyes alone glancing at the bottom of the screen stay in the edge zone', () => {
    const tracker = createGazeTracker({ zones: ZONES })
    const r = look(tracker, { eyeLookDownLeft: 0.55, eyeLookDownRight: 0.55 }, undefined, GOOD, 4)
    expect(r.label).toBe('EDGE')
  })

  it('reports a blink as unknown and keeps the last gaze', () => {
    const tracker = createGazeTracker({ zones: ZONES })
    look(tracker, {}, undefined, GOOD, 3)
    const r = look(tracker, { eyeBlinkLeft: 0.95, eyeBlinkRight: 0.95 })
    expect(r.label).toBe('UNKNOWN')
    expect(r.reason).toBe('blink')
    expect(r.gazePitchDeg).toBeCloseTo(0)
  })

  it('reports a poor camera frame as unknown, never as off-screen', () => {
    const tracker = createGazeTracker({ zones: ZONES })
    const r = look(tracker, { eyeLookDownLeft: 1, eyeLookDownRight: 1 }, undefined, { eyeWidth: 8, brightness: 120 })
    expect(r.label).toBe('UNKNOWN')
    expect(r.reason).toBe('eyes-too-small')
  })

  it('smooths a one-frame spike', () => {
    const tracker = createGazeTracker({ zones: ZONES })
    look(tracker, {}, undefined, GOOD, 3)
    // One noisy frame at -35 deg is halved by smoothing (edge, not off).
    const r = look(tracker, {}, { headYawDeg: 0, headPitchDeg: -35 })
    expect(r.label).not.toBe('OFF_DOWN')
  })
})

describe('createGazeTracker with calibrated zones', () => {
  it('uses personal zones once set, and the defaults again after null', () => {
    const tracker = createGazeTracker({ zones: ZONES })
    const frame = { headYawDeg: 26, headPitchDeg: 0, blendshapes: {}, ...GOOD }
    expect(tracker.update(frame).label).toBe('EDGE')
    tracker.setZones({ downBuffer: -10, downOff: -16, sideBuffer: 12, sideOff: 24 })
    tracker.reset()
    expect(tracker.update(frame).label).toBe('OFF_RIGHT')
    tracker.setZones(null)
    tracker.reset()
    expect(tracker.update(frame).label).toBe('EDGE')
  })
})

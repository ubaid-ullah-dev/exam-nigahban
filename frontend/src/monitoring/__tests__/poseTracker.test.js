import { describe, expect, it } from 'vitest'
import { createPoseTracker, thresholdsFor } from '../poseTracker'

const OPTS = {
  thresholds: { yawLeft: -18, yawRight: 18, pitchUp: 12, pitchDown: -12 },
  lookingAwayThresholds: { yaw: 30, pitch: 22 },
  smoothingAlpha: 0.5,
  hysteresisDeg: 4,
  calibrationFrames: 5,
  baselineMaxDeg: 10,
  baselineAdaptRate: 0,
}

function feed(tracker, angles, times) {
  let result
  for (let i = 0; i < times; i += 1) result = tracker.update(angles)
  return result
}

describe('poseTracker', () => {
  it('learns the student straight-ahead and measures turns from it', () => {
    const tracker = createPoseTracker(OPTS)
    // Camera above the screen: straight ahead reads as 8 deg down.
    feed(tracker, { yawDeg: 0, pitchDeg: -8 }, 5)
    expect(tracker.getBaseline().pitchDeg).toBeCloseTo(-8)
    // Reading the lower part of the screen (-14 raw) is only 6 deg relative.
    expect(feed(tracker, { yawDeg: 0, pitchDeg: -14 }, 4).label).toBe('CENTER')
    // A real look down at the desk.
    expect(feed(tracker, { yawDeg: 0, pitchDeg: -28 }, 4).label).toBe('HEAD_DOWN')
  })

  it('caps the learned baseline so looking down cannot become straight ahead', () => {
    const tracker = createPoseTracker(OPTS)
    feed(tracker, { yawDeg: 0, pitchDeg: -20 }, 5)
    expect(tracker.getBaseline().pitchDeg).toBe(-10)
    expect(feed(tracker, { yawDeg: 0, pitchDeg: -24 }, 4).label).toBe('HEAD_DOWN')
  })

  it('ignores a one-frame jitter spike', () => {
    const tracker = createPoseTracker(OPTS)
    feed(tracker, { yawDeg: 0, pitchDeg: 0 }, 5)
    // One noisy frame at 20 deg yaw is halved by smoothing and stays centred.
    expect(tracker.update({ yawDeg: 20, pitchDeg: 0 }).label).toBe('CENTER')
    expect(tracker.update({ yawDeg: 0, pitchDeg: 0 }).label).toBe('CENTER')
  })

  it('holds a turn at the edge instead of flickering (hysteresis)', () => {
    const tracker = createPoseTracker(OPTS)
    feed(tracker, { yawDeg: 0, pitchDeg: 0 }, 5)
    expect(feed(tracker, { yawDeg: 25, pitchDeg: 0 }, 4).label).toBe('HEAD_RIGHT')
    // Drifting back to 16 deg: below the 18 deg start, above the 14 deg end.
    expect(feed(tracker, { yawDeg: 16, pitchDeg: 0 }, 6).label).toBe('HEAD_RIGHT')
    expect(feed(tracker, { yawDeg: 5, pitchDeg: 0 }, 6).label).toBe('CENTER')
  })

  it('reads left and right from the learned baseline', () => {
    const tracker = createPoseTracker(OPTS)
    // Camera off to one side: straight ahead reads as 7 deg yaw.
    feed(tracker, { yawDeg: 7, pitchDeg: 0 }, 5)
    expect(feed(tracker, { yawDeg: 20, pitchDeg: 0 }, 6).label).toBe('CENTER')
    expect(feed(tracker, { yawDeg: -15, pitchDeg: 0 }, 6).label).toBe('HEAD_LEFT')
  })

  it('starts a new face fresh after the face is lost', () => {
    const tracker = createPoseTracker(OPTS)
    feed(tracker, { yawDeg: 0, pitchDeg: 0 }, 5)
    feed(tracker, { yawDeg: 25, pitchDeg: 0 }, 4)
    tracker.lose()
    expect(tracker.update({ yawDeg: 0, pitchDeg: 0 }).label).toBe('CENTER')
  })

  it('eases only the held direction for hysteresis', () => {
    const base = { yawLeft: -18, yawRight: 18, pitchUp: 12, pitchDown: -12 }
    expect(thresholdsFor('HEAD_DOWN', base, 4)).toEqual({ ...base, pitchDown: -8 })
    expect(thresholdsFor('HEAD_LEFT', base, 4)).toEqual({ ...base, yawLeft: -14 })
    expect(thresholdsFor('CENTER', base, 4)).toEqual(base)
  })
})

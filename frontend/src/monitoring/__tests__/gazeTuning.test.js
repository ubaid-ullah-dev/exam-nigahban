import { describe, expect, it } from 'vitest'
import { MIN_SAMPLES, TUNING_SCENARIOS, eyeSignLooksFlipped, suggestZones } from '../gazeTuning'

const CFG = {
  bufferMarginDeg: 2,
  minBufferWidthDeg: 5,
  sideBufferRange: [10, 28],
  sideOffRange: [22, 40],
  downBufferRange: [-20, -6],
  downOffRange: [-30, -15],
}

const n = (reading, count = MIN_SAMPLES + 2) => Array.from({ length: count }, () => ({ ...reading }))
const look = (yawDeg, pitchDeg, headYawDeg = yawDeg * 0.6, eyeYawDeg = yawDeg * 0.4) => ({
  yawDeg,
  pitchDeg,
  headYawDeg,
  eyeYawDeg,
})

function typicalLab() {
  return {
    center: n(look(0, 0)),
    screen_bottom: n(look(0, -9)),
    keyboard: n(look(0, -14)),
    phone_lap: n(look(0, -32)),
    screen_left: n(look(-13, 0)),
    screen_right: n(look(14, 0)),
    far_left: n(look(-38, 0)),
    far_right: n(look(40, 0)),
  }
}

describe('gaze tuning', () => {
  it('offers the eight situations to record', () => {
    expect(TUNING_SCENARIOS.map((s) => s.id)).toEqual([
      'center',
      'screen_bottom',
      'keyboard',
      'phone_lap',
      'screen_left',
      'screen_right',
      'far_left',
      'far_right',
    ])
  })

  it('places the limits between normal and cheating looks', () => {
    const result = suggestZones(typicalLab(), CFG)
    expect(result.problems).toEqual([])
    // Down: normal up to 14 deg, phone at 32 deg.
    expect(result.zones.downBuffer).toBe(-16)
    expect(result.zones.downOff).toBe(-23)
    // Side: screen edges up to 14 deg, neighbour from 38 deg.
    expect(result.zones.sideBuffer).toBe(16)
    expect(result.zones.sideOff).toBe(26)
  })

  it('never puts off-screen past the phone or neighbour looks', () => {
    const samples = typicalLab()
    samples.phone_lap = n(look(0, -19))
    const result = suggestZones(samples, CFG)
    expect(-result.zones.downOff).toBeLessThan(19)
  })

  it('reports an overlap instead of guessing', () => {
    const samples = typicalLab()
    samples.phone_lap = n(look(0, -13))
    const result = suggestZones(samples, CFG)
    expect(result.zones).toBeNull()
    expect(result.down.ok).toBe(false)
    expect(result.problems[0]).toMatch(/Raise the camera/)
  })

  it('waits until every needed situation is recorded', () => {
    const samples = typicalLab()
    samples.far_right = n(look(40, 0), 3)
    const result = suggestZones(samples, CFG)
    expect(result.side).toBeNull()
    expect(result.zones).toBeNull()
  })

  it('ignores a few stray readings', () => {
    const samples = typicalLab()
    samples.keyboard = [...n(look(0, -14), 20), look(0, -40)]
    expect(suggestZones(samples, CFG).zones.downBuffer).toBe(-16)
  })

  it('spots when eyes and head disagree on left and right', () => {
    const agree = typicalLab()
    expect(eyeSignLooksFlipped(agree)).toBe(false)
    const flipped = typicalLab()
    flipped.far_left = n(look(-38, 0, -20, 10))
    flipped.far_right = n(look(40, 0, 22, -12))
    expect(eyeSignLooksFlipped(flipped)).toBe(true)
  })
})

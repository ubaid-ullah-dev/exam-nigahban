import { describe, expect, it } from 'vitest'
import { CALIBRATION_TARGETS, zonesFromCalibration } from '../gazeCalibration'

const CFG = {
  minSamplesPerTarget: 3,
  minSpreadYawDeg: 6,
  minSpreadPitchDeg: 4,
  bufferMarginDeg: 2,
  offMarginSideDeg: 12,
  offMarginDownDeg: 8,
  minBufferWidthDeg: 5,
  sideBufferRange: [10, 28],
  sideOffRange: [22, 40],
  downBufferRange: [-20, -6],
  downOffRange: [-30, -15],
}

const at = (yawDeg, pitchDeg, n = 5) => Array.from({ length: n }, () => ({ yawDeg, pitchDeg }))

function samplesFor({ left, right, top, bottom }) {
  return {
    center: at(0, 0),
    'top-left': at(left, top),
    'top-right': at(right, top),
    'bottom-right': at(right, bottom),
    'bottom-left': at(left, bottom),
  }
}

describe('zonesFromCalibration', () => {
  it('lists the five targets in order', () => {
    expect(CALIBRATION_TARGETS).toEqual(['center', 'top-left', 'top-right', 'bottom-right', 'bottom-left'])
  })

  it('sets the zones from where this screen ends', () => {
    const result = zonesFromCalibration(samplesFor({ left: -14, right: 15, top: 8, bottom: -10 }), CFG)
    expect(result.edges).toEqual({ left: -14, right: 15, top: 8, bottom: -10 })
    expect(result.zones).toEqual({ sideBuffer: 17, sideOff: 27, downBuffer: -12, downOff: -18 })
  })

  it('gives a wide screen wider zones', () => {
    const result = zonesFromCalibration(samplesFor({ left: -24, right: 25, top: 10, bottom: -14 }), CFG)
    expect(result.zones.sideOff).toBe(37)
    expect(result.zones.downOff).toBe(-22)
  })

  it('never makes detection stricter than the minimum limits', () => {
    const result = zonesFromCalibration(samplesFor({ left: -4, right: 4, top: 3, bottom: -2 }), CFG)
    expect(result.zones.sideBuffer).toBe(10)
    expect(result.zones.sideOff).toBe(22)
    expect(result.zones.downBuffer).toBe(-6)
    expect(result.zones.downOff).toBe(-15)
  })

  it('never switches detection off with an extreme calibration', () => {
    const result = zonesFromCalibration(samplesFor({ left: -45, right: 45, top: 20, bottom: -40 }), CFG)
    expect(result.zones.sideOff).toBe(40)
    expect(result.zones.downOff).toBe(-30)
  })

  it('keeps a usable edge zone between "edge" and "off"', () => {
    const result = zonesFromCalibration(samplesFor({ left: -27, right: 27, top: 8, bottom: -19 }), CFG)
    expect(result.zones.sideOff - result.zones.sideBuffer).toBeGreaterThanOrEqual(5)
    expect(result.zones.downBuffer - result.zones.downOff).toBeGreaterThanOrEqual(5)
  })

  it('rejects a calibration where the eyes did not follow the dots', () => {
    expect(zonesFromCalibration(samplesFor({ left: -1, right: 1, top: 0, bottom: 0 }), CFG)).toBeNull()
    // Left and right swapped.
    expect(zonesFromCalibration(samplesFor({ left: 15, right: -15, top: 8, bottom: -10 }), CFG)).toBeNull()
  })

  it('rejects a target with too few usable readings', () => {
    const samples = samplesFor({ left: -14, right: 15, top: 8, bottom: -10 })
    samples['bottom-left'] = at(-14, -10, 2)
    expect(zonesFromCalibration(samples, CFG)).toBeNull()
    expect(zonesFromCalibration(null, CFG)).toBeNull()
  })

  it('uses the median, so one bad reading does not move an edge', () => {
    const samples = samplesFor({ left: -14, right: 15, top: 8, bottom: -10 })
    samples['top-left'] = [...at(-14, 8, 4), { yawDeg: -60, pitchDeg: 40 }]
    expect(zonesFromCalibration(samples, CFG).edges.left).toBe(-14)
  })
})

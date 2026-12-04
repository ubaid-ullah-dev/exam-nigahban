import { describe, expect, it } from 'vitest'
import { contextWeight, createGazeRuleEngine } from '../gazeRuleEngine'
import { GAZE_RULES } from '../constants'

const RULES = {
  triggerScore: 6,
  drainPerSec: 0.1,
  minEpisodeSec: 0.6,
  gapToleranceMs: 400,
  cooldownSec: 45,
  windowSec: 60,
  maxStepMs: 500,
  severity: 'medium',
  weights: { normal: 1, noInput: 1.5, downWhileTyping: 0.3 },
}

const FRAME_MS = 200
const IDLE = { typing: false, pointer: false }
const MOUSE = { typing: false, pointer: true }
const TYPING = { typing: true, pointer: false }

// Feeds `seconds` of one label at 5 fps; returns all events.
function run(engine, clock, label, seconds, input = IDLE, suppressed = false) {
  const events = []
  const frames = Math.round((seconds * 1000) / FRAME_MS)
  for (let i = 0; i < frames; i += 1) {
    clock.t += FRAME_MS
    events.push(...engine.observe({ label, input, suppressed }, clock.t))
  }
  return events
}

function setup() {
  const engine = createGazeRuleEngine(RULES)
  const clock = { t: 0 }
  engine.observe({ label: 'SCREEN' }, 0)
  return { engine, clock }
}

describe('gaze rule engine: normal behaviour is never reported', () => {
  it('ignores one 2 s glance down', () => {
    const { engine, clock } = setup()
    const events = [...run(engine, clock, 'OFF_DOWN', 2), ...run(engine, clock, 'SCREEN', 60)]
    expect(events).toEqual([])
  })

  it('ignores flicker shorter than the minimum look', () => {
    const { engine, clock } = setup()
    const events = []
    for (let i = 0; i < 40; i += 1) {
      events.push(...run(engine, clock, 'OFF_DOWN', 0.4), ...run(engine, clock, 'SCREEN', 0.6))
    }
    expect(events).toEqual([])
    expect(engine.getScores().GAZE_DOWN).toBe(0)
  })

  it('ignores the edge zone (screen corners, keyboard glances)', () => {
    const { engine, clock } = setup()
    expect(run(engine, clock, 'EDGE', 120)).toEqual([])
  })

  it('counts looking down while typing far less', () => {
    const { engine, clock } = setup()
    expect(run(engine, clock, 'OFF_DOWN', 10, TYPING)).toEqual([])
  })

  it('never reports from unknown frames (dark room, blink, small face)', () => {
    const { engine, clock } = setup()
    expect(run(engine, clock, 'UNKNOWN', 120)).toEqual([])
  })

  it('lets occasional glances drain away', () => {
    const { engine, clock } = setup()
    const events = []
    for (let i = 0; i < 6; i += 1) {
      events.push(...run(engine, clock, 'OFF_DOWN', 1.5), ...run(engine, clock, 'SCREEN', 30))
    }
    expect(events).toEqual([])
  })
})

describe('gaze rule engine: suspicious behaviour is reported', () => {
  it('reports a sustained look down with no keyboard or mouse activity', () => {
    const { engine, clock } = setup()
    const events = run(engine, clock, 'OFF_DOWN', 5)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ eventType: 'GAZE_DOWN', severity: 'medium', occurrences: 1 })
    expect(events[0].durationSeconds).toBeGreaterThanOrEqual(3.5)
  })

  it('reports repeated short looks down (phone-reading rhythm)', () => {
    const { engine, clock } = setup()
    const events = []
    for (let i = 0; i < 6; i += 1) {
      events.push(...run(engine, clock, 'OFF_DOWN', 1.4), ...run(engine, clock, 'SCREEN', 4))
    }
    expect(events).toHaveLength(1)
    expect(events[0].eventType).toBe('GAZE_DOWN')
    expect(events[0].occurrences).toBeGreaterThanOrEqual(3)
  })

  it('reports a sustained far-left and far-right look', () => {
    const left = setup()
    expect(run(left.engine, left.clock, 'OFF_LEFT', 7, MOUSE)[0].eventType).toBe('GAZE_LEFT')
    const right = setup()
    expect(run(right.engine, right.clock, 'OFF_RIGHT', 7, MOUSE)[0].eventType).toBe('GAZE_RIGHT')
  })

  it('does not end a look for a blink or one jittery frame', () => {
    const { engine, clock } = setup()
    const events = []
    for (let i = 0; i < 6; i += 1) {
      events.push(...run(engine, clock, 'OFF_DOWN', 0.8), ...run(engine, clock, 'UNKNOWN', 0.2))
      events.push(...run(engine, clock, 'SCREEN', 0.2))
    }
    expect(events).toHaveLength(1)
  })
})

describe('gaze rule engine: no flooding, no duplicates', () => {
  it('waits for the cooldown before reporting the same direction again', () => {
    const { engine, clock } = setup()
    const first = run(engine, clock, 'OFF_DOWN', 20)
    expect(first).toHaveLength(1)
    const later = run(engine, clock, 'OFF_DOWN', 40)
    expect(later).toHaveLength(1)
  })

  it('drops the event when another engine already reported the moment', () => {
    const { engine, clock } = setup()
    expect(run(engine, clock, 'OFF_DOWN', 5, IDLE, true)).toEqual([])
    expect(engine.getScores().GAZE_DOWN).toBeLessThan(RULES.triggerScore)
  })

  it('keeps each direction independent', () => {
    const { engine, clock } = setup()
    run(engine, clock, 'OFF_LEFT', 2)
    run(engine, clock, 'OFF_DOWN', 2)
    const scores = engine.getScores()
    expect(scores.GAZE_LEFT).toBeGreaterThan(0)
    expect(scores.GAZE_DOWN).toBeGreaterThan(0)
    expect(scores.GAZE_RIGHT).toBe(0)
  })

  it('caps the time step so a frozen tab cannot add a burst', () => {
    const { engine } = setup()
    engine.observe({ label: 'OFF_DOWN' }, 200)
    engine.observe({ label: 'OFF_DOWN' }, 1000)
    const events = engine.observe({ label: 'OFF_DOWN' }, 60000)
    expect(events).toEqual([])
  })

  it('reset() clears every score', () => {
    const { engine, clock } = setup()
    run(engine, clock, 'OFF_DOWN', 3)
    engine.reset()
    expect(Object.values(engine.getScores())).toEqual([0, 0, 0])
  })
})

describe('contextWeight', () => {
  it('weights typing, no input and normal activity', () => {
    expect(contextWeight('GAZE_DOWN', TYPING, RULES)).toBe(0.3)
    expect(contextWeight('GAZE_LEFT', TYPING, RULES)).toBe(1)
    expect(contextWeight('GAZE_DOWN', IDLE, RULES)).toBe(1.5)
    expect(contextWeight('GAZE_DOWN', MOUSE, RULES)).toBe(1)
  })

  it('ships the planned defaults', () => {
    expect(GAZE_RULES).toMatchObject({ triggerScore: 6, drainPerSec: 0.1, cooldownSec: 45, minEpisodeSec: 0.6 })
  })
})

import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createViolationAlertGate, violationReason } from '../violationAlert'
import ViolationOverlay from '../ViolationOverlay'
import { VIOLATION_ALERT_COOLDOWN_MS, VIOLATION_ALERT_DURATION_MS } from '../constants'

describe('violation alert gate', () => {
  it('uses a 3 s warning and a 10 s quiet period', () => {
    expect(VIOLATION_ALERT_DURATION_MS).toBe(3000)
    expect(VIOLATION_ALERT_COOLDOWN_MS).toBe(10000)
  })

  it('shows the first violation', () => {
    const gate = createViolationAlertGate({ durationMs: 3000, cooldownMs: 10000 })
    expect(gate.tryStart(0)).toBe(true)
  })

  it('does not restart while a warning is showing', () => {
    const gate = createViolationAlertGate({ durationMs: 3000, cooldownMs: 10000 })
    gate.tryStart(0)
    expect(gate.tryStart(1500)).toBe(false)
  })

  it('keeps a quiet period after each warning', () => {
    const gate = createViolationAlertGate({ durationMs: 3000, cooldownMs: 10000 })
    gate.tryStart(0)
    expect(gate.tryStart(5000)).toBe(false)
    expect(gate.tryStart(12999)).toBe(false)
    expect(gate.tryStart(13000)).toBe(true)
  })

  it('reset() allows a warning straight away', () => {
    const gate = createViolationAlertGate({ durationMs: 3000, cooldownMs: 10000 })
    gate.tryStart(0)
    gate.reset()
    expect(gate.tryStart(1)).toBe(true)
  })
})

describe('violationReason', () => {
  it('names what happened in a few words', () => {
    expect(violationReason('HEAD_LEFT')).toBe('Head turned left')
    expect(violationReason('MOBILE_PHONE')).toBe('Mobile phone detected')
    expect(violationReason('LEFT_EXAM_SCREEN')).toBe('Left the exam screen')
  })

  it('has a neutral fallback for an unknown type', () => {
    expect(violationReason('SOMETHING_NEW')).toBe('Exam rule broken')
  })
})

describe('ViolationOverlay', () => {
  it('renders nothing when no warning is active', () => {
    expect(renderToStaticMarkup(<ViolationOverlay alert={null} />)).toBe('')
  })
})

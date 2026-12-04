import { describe, expect, it } from 'vitest'
import {
  formatMinutesLeft,
  latestViolationText,
  parseServerUtc,
  statusChips,
  timeAgo,
  timeLeft,
  violationsByType,
} from '../liveSummary'

const NOW = Date.parse('2026-11-28T10:00:00Z')

describe('live summary helpers', () => {
  it('reads naive server times as UTC', () => {
    expect(parseServerUtc('2026-11-28T10:00:00')).toBe(NOW)
    expect(parseServerUtc('2026-11-28T10:00:00Z')).toBe(NOW)
    expect(parseServerUtc(null)).toBeNull()
  })

  it('says how long ago something happened', () => {
    expect(timeAgo('2026-11-28T09:59:55', NOW)).toBe('just now')
    expect(timeAgo('2026-11-28T09:59:15', NOW)).toBe('45 s ago')
    expect(timeAgo('2026-11-28T09:57:00', NOW)).toBe('3 min ago')
    expect(timeAgo('2026-11-28T08:55:00', NOW)).toBe('1 h 5 min ago')
  })

  it('works out the time left', () => {
    expect(timeLeft('2026-11-28T09:30:00', '2026-11-28T10:30:00', NOW)).toEqual({ minutes: 30, usedFraction: 0.5 })
    expect(timeLeft('2026-11-28T09:00:00', '2026-11-28T09:30:00', NOW).minutes).toBe(0)
    expect(formatMinutesLeft(0)).toBe('Time up')
    expect(formatMinutesLeft(25)).toBe('25 min left')
    expect(formatMinutesLeft(95)).toBe('1 h 35 min left')
  })

  it('flags only what needs attention, most serious first', () => {
    expect(statusChips({ online: true, identity: 'recheck_ok' }, NOW)).toEqual([])
    const chips = statusChips(
      { online: false, identity: 'recheck_mismatch', paused_until: '2026-11-28T10:05:00' },
      NOW,
    ).map((c) => c.label)
    expect(chips).toEqual(['Identity mismatch', 'Paused', 'Offline'])
    // An expired pause is not shown.
    expect(statusChips({ online: true, paused_until: '2026-11-28T09:55:00' }, NOW)).toEqual([])
  })

  it('describes the latest violation', () => {
    expect(latestViolationText({ recent_violations: [] }, NOW)).toBeNull()
    expect(
      latestViolationText({ recent_violations: [{ event_type: 'GAZE_DOWN', detected_at: '2026-11-28T09:58:00' }] }, NOW),
    ).toBe('Eyes Down · 2 min ago')
  })

  it('lists violations by type, busiest first', () => {
    expect(violationsByType({ violations_by_type: { MOBILE_PHONE: 1, GAZE_DOWN: 3 } })).toEqual([
      { type: 'GAZE_DOWN', label: 'Eyes Down', count: 3 },
      { type: 'MOBILE_PHONE', label: 'Mobile Phone', count: 1 },
    ])
  })
})

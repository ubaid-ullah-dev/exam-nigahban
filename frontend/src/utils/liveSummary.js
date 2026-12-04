// Display helpers for a live candidate's session summary (live tiles and
// the large view). Pure, so the wording and maths are unit-tested.

import { eventTypeLabel } from './monitoringStatus'

// Server datetimes are naive UTC ("2026-11-28T10:00:00").
export function parseServerUtc(value) {
  if (!value) return null
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? null : ms
}

/** "just now", "45 s ago", "3 min ago", "1 h 5 min ago". */
export function timeAgo(value, nowMs = Date.now()) {
  const ms = parseServerUtc(value)
  if (ms == null) return ''
  const seconds = Math.max(0, Math.round((nowMs - ms) / 1000))
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds} s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return `${hours} h ${minutes % 60} min ago`
}

/** Time left in the session: minutes (rounded up) and the used fraction 0-1. */
export function timeLeft(startedAt, endsAt, nowMs = Date.now()) {
  const start = parseServerUtc(startedAt)
  const end = parseServerUtc(endsAt)
  if (start == null || end == null || end <= start) return null
  const leftMs = Math.max(0, end - nowMs)
  return {
    minutes: Math.ceil(leftMs / 60000),
    usedFraction: Math.min(1, Math.max(0, (nowMs - start) / (end - start))),
  }
}

export function formatMinutesLeft(minutes) {
  if (minutes <= 0) return 'Time up'
  if (minutes < 60) return `${minutes} min left`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`
}

/** Short status chips worth an invigilator's attention, most serious first. */
export function statusChips(candidate, nowMs = Date.now()) {
  const chips = []
  if (candidate.identity === 'recheck_mismatch') chips.push({ key: 'identity', label: 'Identity mismatch', tone: 'danger' })
  const pausedUntil = parseServerUtc(candidate.paused_until)
  if (pausedUntil != null && pausedUntil > nowMs) chips.push({ key: 'paused', label: 'Paused', tone: 'warning' })
  if (!candidate.online) chips.push({ key: 'offline', label: 'Offline', tone: 'muted' })
  return chips
}

/** The newest violation as "Eyes Down · 2 min ago", or null. */
export function latestViolationText(candidate, nowMs = Date.now()) {
  const latest = candidate.recent_violations?.[0]
  if (!latest) return null
  return `${eventTypeLabel(latest.event_type)} · ${timeAgo(latest.detected_at, nowMs)}`
}

/** Violations by type, busiest first, labelled. */
export function violationsByType(candidate) {
  return Object.entries(candidate.violations_by_type || {})
    .map(([type, count]) => ({ type, label: eventTypeLabel(type), count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

export const IDENTITY_TEXT = {
  verified: 'Verified at the start',
  approved: 'Approved in person',
  recheck_ok: 'Last re-check matched',
  recheck_mismatch: 'Last re-check did not match',
}

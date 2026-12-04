import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { VIOLATION_ALERT_DURATION_MS } from './constants'
import { violationReason } from './violationAlert'

function WarningIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3.5 2.5 20h19L12 3.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="M12 10v4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="17.2" r="1.1" fill="currentColor" />
    </svg>
  )
}

/**
 * Red warning shown for a few seconds after a violation is recorded. A
 * see-through red layer covers the whole page, so the exam stays visible
 * but cannot be used; the caller makes the page underneath inert so the
 * keyboard is blocked too. One steady colour, never flashing (WCAG 2.3.1).
 */
export default function ViolationOverlay({ alert }) {
  const totalSec = Math.round(VIOLATION_ALERT_DURATION_MS / 1000)
  const [secondsLeft, setSecondsLeft] = useState(totalSec)

  useEffect(() => {
    if (!alert) return undefined
    setSecondsLeft(totalSec)
    const interval = setInterval(() => setSecondsLeft((s) => Math.max(1, s - 1)), 1000)
    return () => clearInterval(interval)
  }, [alert, totalSec])

  if (!alert) return null

  return createPortal(
    <div
      key={alert.id}
      className="violation-overlay"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="violation-overlay-title"
      aria-describedby="violation-overlay-reason"
    >
      <div className="violation-overlay__card">
        <div className="violation-overlay__head">
          <WarningIcon />
          <h2 id="violation-overlay-title" className="violation-overlay__title">
            Violation detected
          </h2>
        </div>
        <p id="violation-overlay-reason" className="violation-overlay__reason">
          {violationReason(alert.eventType)}
        </p>
        <p className="violation-overlay__foot">
          Recorded for review <span aria-hidden="true">· {secondsLeft}s</span>
        </p>
      </div>
    </div>,
    document.body,
  )
}

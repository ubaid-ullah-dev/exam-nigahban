import { useEffect, useRef, useState } from 'react'
import { useLiveStream } from '../../../context/LiveViewContext'
import { formatMinutesLeft, latestViolationText, statusChips, timeLeft } from '../../../utils/liveSummary'
import LiveVideo from './LiveVideo'
import { useNow } from './useNow'

// How long a new violation stays highlighted on the tile.
const FRESH_MS = 60_000

// One candidate's live camera tile with their session at a glance: name,
// ID, unreviewed alerts, the latest violation, time left and any status
// that needs attention. The stream is only requested while the tile is on
// screen, which keeps bandwidth down on long lists.
export default function LiveTile({ candidate, compact = false, onOpen }) {
  const ref = useRef(null)
  const [visible, setVisible] = useState(false)
  const now = useNow(15000)

  useEffect(() => {
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return undefined
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '80px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const { stream, status, reason } = useLiveStream(candidate.session_id, visible && candidate.online)
  const alerts = candidate.pending_violations
  const latest = latestViolationText(candidate, now)
  const latestAt = candidate.recent_violations?.[0]?.detected_at
  const fresh = latestAt && now - Date.parse(`${latestAt}${/[zZ]$/.test(latestAt) ? '' : 'Z'}`) < FRESH_MS
  const chips = statusChips(candidate, now).filter((chip) => chip.key !== 'offline')
  const left = timeLeft(candidate.started_at, candidate.ends_at, now)
  const label = `${candidate.full_name}, ${candidate.student_id}${alerts ? `, ${alerts} unreviewed alerts` : ''}`

  return (
    <button
      ref={ref}
      type="button"
      className={`live-tile${compact ? ' live-tile--compact' : ''}${fresh ? ' live-tile--fresh' : ''}`}
      onClick={() => onOpen?.(candidate)}
      aria-label={`Open live view of ${label}`}
    >
      <span className="live-tile__media">
        {candidate.online ? (
          <LiveVideo stream={stream} status={status} reason={reason} className="live-tile__video" />
        ) : (
          <span className="live-video live-tile__video">
            <span className="live-video__placeholder">Offline</span>
          </span>
        )}
        {!compact && (
          <>
            <span className="live-tile__badges">
              {alerts > 0 && (
                <span className="live-tile__alerts" title="Unreviewed violations">
                  {alerts}
                </span>
              )}
              {candidate.total_violations > 0 && (
                <span className="live-tile__total" title="Violations this session">
                  {candidate.total_violations} total
                </span>
              )}
            </span>
            {chips.length > 0 && (
              <span className="live-tile__chips">
                {chips.map((chip) => (
                  <span key={chip.key} className={`live-chip live-chip--${chip.tone}`}>
                    {chip.label}
                  </span>
                ))}
              </span>
            )}
            {latest && <span className="live-tile__latest">{latest}</span>}
          </>
        )}
      </span>
      {left && !compact && (
        <span className="live-tile__time" aria-hidden="true">
          <span style={{ width: `${Math.round(left.usedFraction * 100)}%` }} />
        </span>
      )}
      <span className="live-tile__meta">
        <span className={`live-tile__dot live-tile__dot--${alerts ? 'alert' : candidate.online ? 'ok' : 'off'}`} aria-hidden="true" />
        <span className="live-tile__name">{candidate.full_name}</span>
        <span className="live-tile__id">{candidate.student_id}</span>
        {compact && alerts > 0 && <span className="live-tile__alerts">{alerts}</span>}
        {!compact && left && <span className="live-tile__left">{formatMinutesLeft(left.minutes)}</span>}
      </span>
      {compact && latest && <span className="live-tile__latest-compact">{latest}</span>}
    </button>
  )
}

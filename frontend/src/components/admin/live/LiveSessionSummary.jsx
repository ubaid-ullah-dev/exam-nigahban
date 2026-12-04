import { Link } from 'react-router-dom'
import { eventTypeLabel } from '../../../utils/monitoringStatus'
import { formatDateTimePKT } from '../../../utils/dateFormat'
import {
  IDENTITY_TEXT,
  formatMinutesLeft,
  statusChips,
  timeAgo,
  timeLeft,
  violationsByType,
} from '../../../utils/liveSummary'
import { useNow } from './useNow'

// The full session picture for one live candidate: time, progress,
// identity, violations by type and the latest ones, with shortcuts to
// review them. Used in the large live view (and the evidence review panel).
export default function LiveSessionSummary({ candidate, onNavigate }) {
  const now = useNow(15000)
  const left = timeLeft(candidate.started_at, candidate.ends_at, now)
  const chips = statusChips(candidate, now)
  const byType = violationsByType(candidate)
  const eventsLink = `/admin/monitoring?view=events&session=${candidate.session_id}`

  return (
    <aside className="live-summary" aria-label="Session summary">
      {chips.length > 0 && (
        <div className="live-summary__chips">
          {chips.map((chip) => (
            <span key={chip.key} className={`live-chip live-chip--${chip.tone}`}>
              {chip.label}
            </span>
          ))}
        </div>
      )}

      <dl className="live-summary__facts">
        <div>
          <dt>Time</dt>
          <dd>{left ? formatMinutesLeft(left.minutes) : '—'}</dd>
        </div>
        {candidate.question_count != null && (
          <div>
            <dt>Answered</dt>
            <dd>
              {candidate.answered} / {candidate.question_count}
            </dd>
          </div>
        )}
        <div>
          <dt>Violations</dt>
          <dd>
            {candidate.total_violations}
            {candidate.pending_violations > 0 && (
              <span className="live-summary__pending"> · {candidate.pending_violations} unreviewed</span>
            )}
          </dd>
        </div>
        {candidate.identity && (
          <div>
            <dt>Identity</dt>
            <dd className={candidate.identity === 'recheck_mismatch' ? 'text-danger fw-semibold' : undefined}>
              {IDENTITY_TEXT[candidate.identity] || candidate.identity}
            </dd>
          </div>
        )}
      </dl>
      {left && (
        <div className="live-summary__progress" aria-hidden="true">
          <span style={{ width: `${Math.round(left.usedFraction * 100)}%` }} />
        </div>
      )}

      {byType.length > 0 && (
        <section className="live-summary__section">
          <h3 className="live-summary__heading">By type</h3>
          <ul className="live-summary__types">
            {byType.map(({ type, label, count }) => (
              <li key={type}>
                <span>{label}</span>
                <strong>×{count}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="live-summary__section">
        <h3 className="live-summary__heading">Latest</h3>
        {candidate.recent_violations?.length ? (
          <ol className="live-summary__timeline">
            {candidate.recent_violations.map((v) => (
              <li key={v.id} className={v.status === 'PENDING_REVIEW' ? 'is-pending' : undefined}>
                <span className="live-summary__type">{eventTypeLabel(v.event_type)}</span>
                <span className="live-summary__when" title={formatDateTimePKT(v.detected_at)}>
                  {timeAgo(v.detected_at, now)}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="live-summary__empty">No violations this session.</p>
        )}
      </section>

      <div className="live-summary__actions">
        {candidate.pending_violations > 0 && (
          <Link to={`${eventsLink}&status=PENDING_REVIEW`} className="btn btn-primary btn-sm" onClick={onNavigate}>
            Review unreviewed ({candidate.pending_violations})
          </Link>
        )}
        <Link to={`/admin/reports/sessions/${candidate.session_id}`} className="btn btn-outline-primary btn-sm" onClick={onNavigate}>
          Session report
        </Link>
      </div>
    </aside>
  )
}

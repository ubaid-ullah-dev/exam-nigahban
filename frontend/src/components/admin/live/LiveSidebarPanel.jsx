import { NavLink } from 'react-router-dom'
import { useLiveView } from '../../../context/LiveViewContext'
import LiveTile from './LiveTile'

// Sidebar section of the live camera wall: shown only while live view is
// ON for at least one exam. Lists the candidates with name, ID and a small
// live camera tile; click one for the large view.
export default function LiveSidebarPanel({ onNavigate }) {
  const live = useLiveView()
  if (!live) return null
  const { liveCandidates, openPeek } = live
  if (!live.exams.some((exam) => exam.live_view_on)) return null

  const online = liveCandidates.filter((c) => c.online).length

  return (
    <section className="live-side" aria-labelledby="live-side-title">
      <div className="live-side__head">
        <span id="live-side-title" className="live-side__title">
          <span className="live-badge__dot" aria-hidden="true" />
          Live view
        </span>
        <span className="live-side__count">{online} online</span>
      </div>
      {liveCandidates.length === 0 ? (
        <p className="live-side__empty">No candidate is taking a live exam.</p>
      ) : (
        <div className="live-side__list">
          {liveCandidates.map((candidate) => (
            <LiveTile key={candidate.session_id} candidate={candidate} compact onOpen={openPeek} />
          ))}
        </div>
      )}
      <NavLink to="/admin/live" className="live-side__all" onClick={onNavigate}>
        Open full live view →
      </NavLink>
    </section>
  )
}

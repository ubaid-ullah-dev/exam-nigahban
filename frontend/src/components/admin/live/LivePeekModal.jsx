import { useEffect, useState } from 'react'
import { recordLivePeek } from '../../../api/liveView'
import { useLiveStream, useLiveView } from '../../../context/LiveViewContext'
import { formatDateTimePKT } from '../../../utils/dateFormat'
import LiveVideo from './LiveVideo'
import LiveSessionSummary from './LiveSessionSummary'

const lastPeekRecordedAt = new Map()

// One audit record per opening (React may run effects twice in development).
function recordOnce(sessionId, target) {
  const key = `${sessionId}:${target}`
  const last = lastPeekRecordedAt.get(key) ?? 0
  if (Date.now() - last > 3000) {
    lastPeekRecordedAt.set(key, Date.now())
    recordLivePeek(sessionId, target).catch(() => {})
  }
}

// Large live view of one candidate ("peek"). The camera switches to the
// sharper quality while open. On screen-share exams a Screen tab shows a
// live copy of the screen the candidate is already sharing for the exam,
// only while that tab is open. Both are recorded in the audit history.
export default function LivePeekModal({ candidate: opened, onClose }) {
  const { setQuality, setScreen, screens, liveCandidates } = useLiveView()
  // Always the freshest summary for this candidate (refreshed live).
  const candidate = liveCandidates.find((c) => c.session_id === opened.session_id) ?? opened
  const { stream, status, reason } = useLiveStream(candidate.session_id, true)
  const [tab, setTab] = useState('camera')
  const sessionId = candidate.session_id
  const screen = screens[sessionId]

  useEffect(() => {
    recordOnce(sessionId, 'camera')
    setQuality(sessionId, 'peek')
    return () => setQuality(sessionId, 'tile')
  }, [sessionId, setQuality])

  useEffect(() => {
    if (tab !== 'screen') return undefined
    recordOnce(sessionId, 'screen')
    setScreen(sessionId, true)
    return () => setScreen(sessionId, false)
  }, [tab, sessionId, setScreen])

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal d-block live-peek" role="dialog" aria-modal="true" aria-labelledby="live-peek-title">
      <div className="modal-dialog modal-xl modal-dialog-centered">
        <div className="modal-content">
          <div className="modal-header">
            <div>
              <h2 id="live-peek-title" className="modal-title h5 mb-0">
                {candidate.full_name} <span className="text-muted fw-normal">· {candidate.student_id}</span>
              </h2>
              <div className="small text-muted">
                {candidate.examTitle} · started {formatDateTimePKT(candidate.started_at)}
              </div>
            </div>
            <button type="button" className="btn-close" aria-label="Close live view" onClick={onClose} />
          </div>
          <div className="modal-body live-peek__body">
            <div className="live-peek__main">
              {candidate.requireScreenShare && (
                <div className="btn-group btn-group-sm mb-3" role="tablist" aria-label="What to view">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'camera'}
                    className={`btn ${tab === 'camera' ? 'btn-primary' : 'btn-outline-primary'}`}
                    onClick={() => setTab('camera')}
                  >
                    Camera
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'screen'}
                    className={`btn ${tab === 'screen' ? 'btn-primary' : 'btn-outline-primary'}`}
                    onClick={() => setTab('screen')}
                  >
                    Screen
                  </button>
                </div>
              )}

              {tab === 'camera' ? (
                <LiveVideo stream={stream} status={status} reason={reason} className="live-peek__video" />
              ) : screen?.unavailable ? (
                <div className="live-video live-peek__screen">
                  <span className="live-video__placeholder">The candidate is not sharing their screen right now.</span>
                </div>
              ) : (
                <LiveVideo
                  stream={screen?.stream ?? null}
                  status={status}
                  reason={reason}
                  className="live-peek__screen"
                />
              )}

              <p className="small text-muted mb-0 mt-2">
                <span className="live-badge me-2">
                  <span className="live-badge__dot" aria-hidden="true" />
                  Live
                </span>
                Never recorded. This view is noted in the audit history.
              </p>
            </div>
            <LiveSessionSummary candidate={candidate} onNavigate={onClose} />
          </div>
        </div>
      </div>
      <div className="modal-backdrop show" style={{ zIndex: -1 }} onClick={onClose} aria-hidden="true" />
    </div>
  )
}

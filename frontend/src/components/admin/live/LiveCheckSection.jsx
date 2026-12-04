import { useCallback, useEffect, useState } from 'react'
import { endLiveCheck, getLiveSessionSummary, startLiveCheck } from '../../../api/liveView'
import { useLiveStream, useLiveView } from '../../../context/LiveViewContext'
import { getErrorMessage } from '../../../utils/apiError'
import LiveSessionSummary from './LiveSessionSummary'
import LiveVideo from './LiveVideo'

// The live check is renewed this often while the review stays open and
// visible (the server ends it by itself after two minutes otherwise).
const RENEW_MS = 45_000
const SUMMARY_REFRESH_MS = 15_000
// Ending is delayed this long and cancelled if the same review is still
// open (React mounts components twice in development).
const END_DELAY_MS = 400
const pendingEnds = new Map()

function scheduleEnd(sessionId) {
  clearTimeout(pendingEnds.get(sessionId))
  pendingEnds.set(
    sessionId,
    setTimeout(() => {
      pendingEnds.delete(sessionId)
      endLiveCheck(sessionId).catch(() => {})
    }, END_DELAY_MS),
  )
}

function cancelEnd(sessionId) {
  clearTimeout(pendingEnds.get(sessionId))
  pendingEnds.delete(sessionId)
}

function LiveCheckView({ sessionId, requireScreenShare }) {
  const { setQuality, setScreen, screens } = useLiveView()
  const { stream, status, reason } = useLiveStream(sessionId, true)
  const [tab, setTab] = useState('camera')
  const screen = screens[sessionId]

  useEffect(() => {
    setQuality(sessionId, 'peek')
    return () => setQuality(sessionId, 'tile')
  }, [sessionId, setQuality])

  useEffect(() => {
    if (tab !== 'screen') return undefined
    setScreen(sessionId, true)
    return () => setScreen(sessionId, false)
  }, [tab, sessionId, setScreen])

  return (
    <div>
      {requireScreenShare && (
        <div className="btn-group btn-group-sm mb-2" role="tablist" aria-label="What to view">
          {['camera', 'screen'].map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={`btn ${tab === t ? 'btn-primary' : 'btn-outline-primary'}`}
              onClick={() => setTab(t)}
            >
              {t === 'camera' ? 'Camera' : 'Screen'}
            </button>
          ))}
        </div>
      )}
      {tab === 'camera' ? (
        <LiveVideo stream={stream} status={status} reason={reason} className="live-check__video" />
      ) : screen?.unavailable ? (
        <div className="live-video live-check__screen">
          <span className="live-video__placeholder">The candidate is not sharing their screen right now.</span>
        </div>
      ) : (
        <LiveVideo stream={screen?.stream ?? null} status={status} reason={reason} className="live-check__screen" />
      )}
    </div>
  )
}

/**
 * "Watch live" while reviewing a violation: shows the candidate's live
 * camera (and screen, on screen-share exams) next to the evidence, with
 * their session summary. Works even when live view is off for the exam,
 * for this one candidate only; ends when the review closes, on "Stop", or
 * by itself after two minutes without renewal. Audited on the server.
 */
export default function LiveCheckSection({ sessionId }) {
  const live = useLiveView()
  const [state, setState] = useState('idle') // idle | starting | live | ended
  const [error, setError] = useState('')
  const [check, setCheck] = useState(null) // { require_screen_share, online }
  const [summary, setSummary] = useState(null)

  const stop = useCallback(() => {
    setState('idle')
    setCheck(null)
  }, [])

  const start = async () => {
    setState('starting')
    setError('')
    try {
      setCheck(await startLiveCheck(sessionId))
      setState('live')
    } catch (err) {
      setState('idle')
      setError(getErrorMessage(err, 'Live view is not available for this candidate.'))
    }
  }

  // Keep the check alive while the review is open and visible; end it when
  // the review closes (unmount).
  useEffect(() => {
    if (state !== 'live') return undefined
    cancelEnd(sessionId)
    const renew = setInterval(() => {
      if (document.visibilityState === 'visible') startLiveCheck(sessionId).catch(() => {})
    }, RENEW_MS)
    return () => {
      clearInterval(renew)
      scheduleEnd(sessionId)
    }
  }, [state, sessionId])

  // Session summary beside the video, refreshed while watching.
  useEffect(() => {
    if (state !== 'live') return undefined
    let cancelled = false
    const load = () =>
      getLiveSessionSummary(sessionId)
        .then((data) => !cancelled && setSummary(data))
        .catch((err) => {
          if (!cancelled && err?.response?.status === 409) setState('ended')
        })
    load()
    const timer = setInterval(load, SUMMARY_REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [state, sessionId])

  if (!live) return null

  if (state !== 'live') {
    return (
      <section className="live-check live-check--idle" aria-labelledby="live-check-title">
        <div>
          <h3 id="live-check-title" className="h6 mb-1">
            See the candidate now
          </h3>
          <p className="small text-muted mb-0">
            {state === 'ended'
              ? 'This exam session has ended, so live view is no longer available.'
              : 'Watch their camera live before you decide. They will see a "Live view on" badge; nothing is recorded.'}
          </p>
          {error && <p className="small text-danger mb-0 mt-1">{error}</p>}
        </div>
        {state !== 'ended' && (
          <button type="button" className="btn btn-outline-primary btn-sm" disabled={state === 'starting'} onClick={start}>
            {state === 'starting' ? 'Connecting…' : 'Watch live'}
          </button>
        )}
      </section>
    )
  }

  const candidate = summary ? { ...summary, requireScreenShare: check?.require_screen_share } : null

  return (
    <section className="live-check" aria-labelledby="live-check-title">
      <div className="live-check__head">
        <h3 id="live-check-title" className="h6 mb-0">
          <span className="live-badge me-2">
            <span className="live-badge__dot" aria-hidden="true" />
            Live
          </span>
          {summary ? `${summary.full_name} · ${summary.student_id}` : 'Candidate'}
        </h3>
        <button type="button" className="btn btn-outline-secondary btn-sm" onClick={stop}>
          Stop watching
        </button>
      </div>
      <div className="live-check__body">
        <LiveCheckView sessionId={sessionId} requireScreenShare={Boolean(check?.require_screen_share)} />
        {candidate ? <LiveSessionSummary candidate={candidate} /> : <p className="small text-muted">Loading session…</p>}
      </div>
      <p className="small text-muted mb-0 mt-2">
        Never recorded. Ends when you close this review, and is noted in the audit history.
      </p>
    </section>
  )
}

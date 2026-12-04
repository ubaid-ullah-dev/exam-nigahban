import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { listLiveViewAudit } from '../../api/liveView'
import { useLiveView } from '../../context/LiveViewContext'
import { getErrorMessage } from '../../utils/apiError'
import { formatDateTimePKT } from '../../utils/dateFormat'
import ConfirmModal from '../../components/ConfirmModal'
import LiveTile from '../../components/admin/live/LiveTile'

const PAGE_SIZE = 24

const AUDIT_TEXT = {
  STARTED: 'turned live view on',
  STOPPED: 'turned live view off',
  PEEKED: 'opened a large view of',
  SCREEN_PEEKED: 'viewed the screen of',
  LIVE_CHECK: 'watched live while reviewing',
}

// Optional live camera wall: pick an exam that allows live view, turn it
// on or off, and watch every candidate as a tile. Click a tile for a
// larger, sharper view.
export default function LiveViewPage() {
  const { exams, candidatesByExam, setLive, refresh, openPeek } = useLiveView()
  const [examId, setExamId] = useState(null)
  const [confirm, setConfirm] = useState(null) // 'start' | 'stop'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [onlyAlerts, setOnlyAlerts] = useState(false)
  const [page, setPage] = useState(0)
  const [audit, setAudit] = useState([])

  // Default to the first exam that is live, else the first that allows it.
  useEffect(() => {
    if (examId != null && exams.some((e) => e.id === examId)) return
    const first = exams.find((e) => e.live_view_on) ?? exams[0]
    setExamId(first?.id ?? null)
  }, [exams, examId])

  const loadAudit = () => listLiveViewAudit(10).then(setAudit).catch(() => {})
  useEffect(() => {
    loadAudit()
  }, [])

  const exam = exams.find((e) => e.id === examId) ?? null
  const candidates = useMemo(() => {
    const list = (exam && candidatesByExam[exam.id]) || []
    return list
      .filter((c) => !onlyAlerts || c.pending_violations > 0)
      .map((c) => ({ ...c, examId: exam.id, examTitle: exam.title, requireScreenShare: exam.require_screen_share }))
  }, [exam, candidatesByExam, onlyAlerts])
  const pageCount = Math.max(1, Math.ceil(candidates.length / PAGE_SIZE))
  const visible = candidates.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE)

  useEffect(() => {
    if (page >= pageCount) setPage(0)
  }, [page, pageCount])

  const handleSwitch = async () => {
    setBusy(true)
    setError('')
    try {
      await setLive(exam.id, confirm === 'start')
      loadAudit()
    } catch (err) {
      setError(getErrorMessage(err, 'Unable to change live view.'))
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  return (
    <div className="live-page">
      <div className="d-flex flex-wrap align-items-start justify-content-between gap-3 mb-3">
        <div>
          <h1 className="h4 mb-1">Live view</h1>
          <p className="text-muted small mb-0">
            Watch candidates&apos; cameras live during an exam. Off until you turn it on, never recorded.
          </p>
        </div>
        {exam && (
          <div className="d-flex align-items-center gap-2">
            {exam.live_view_on && (
              <span className="live-badge">
                <span className="live-badge__dot" aria-hidden="true" />
                Live view on
              </span>
            )}
            <button
              type="button"
              className={`btn ${exam.live_view_on ? 'btn-outline-danger' : 'btn-primary'}`}
              disabled={busy}
              onClick={() => setConfirm(exam.live_view_on ? 'stop' : 'start')}
            >
              {exam.live_view_on ? 'Stop live view' : 'Start live view'}
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="alert alert-danger py-2 small" role="alert">
          {error}
        </div>
      )}

      {exams.length === 0 ? (
        <div className="card">
          <div className="card-body text-center py-5">
            <h2 className="h6">No exam allows live view right now</h2>
            <p className="text-muted small mb-3">
              Live view is available for active exams with &ldquo;Allow live view&rdquo; turned on, so
              students are told in advance.
            </p>
            <Link to="/admin/exams" className="btn btn-outline-primary btn-sm">
              Go to Exams
            </Link>
          </div>
        </div>
      ) : (
        <>
          <div className="d-flex flex-wrap align-items-center gap-3 mb-3">
            <label className="d-flex align-items-center gap-2 small mb-0">
              <span className="fw-semibold">Exam</span>
              <select
                className="form-select form-select-sm"
                value={examId ?? ''}
                onChange={(e) => {
                  setExamId(Number(e.target.value))
                  setPage(0)
                }}
              >
                {exams.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title} {e.live_view_on ? '(live)' : ''}
                  </option>
                ))}
              </select>
            </label>
            {exam && (
              <span className="small text-muted">
                {exam.online_count} online · {exam.in_progress_count} taking the exam
              </span>
            )}
            <div className="form-check form-switch mb-0 ms-md-auto">
              <input
                id="live-only-alerts"
                type="checkbox"
                role="switch"
                className="form-check-input"
                checked={onlyAlerts}
                onChange={(e) => setOnlyAlerts(e.target.checked)}
              />
              <label htmlFor="live-only-alerts" className="form-check-label small">
                Only with alerts
              </label>
            </div>
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={refresh}>
              Refresh
            </button>
          </div>

          {!exam?.live_view_on ? (
            <div className="card">
              <div className="card-body text-center py-5 text-muted small">
                Live view is off for this exam. Turn it on to see candidates&apos; cameras.
              </div>
            </div>
          ) : visible.length === 0 ? (
            <div className="card">
              <div className="card-body text-center py-5 text-muted small">
                {onlyAlerts ? 'No candidate has unreviewed alerts.' : 'No candidate is taking this exam right now.'}
              </div>
            </div>
          ) : (
            <>
              <div className="live-grid">
                {visible.map((candidate) => (
                  <LiveTile key={candidate.session_id} candidate={candidate} onOpen={openPeek} />
                ))}
              </div>
              {pageCount > 1 && (
                <div className="d-flex justify-content-center align-items-center gap-2 mt-3 small">
                  <button type="button" className="btn btn-outline-secondary btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                    Previous
                  </button>
                  <span>
                    Page {page + 1} of {pageCount}
                  </span>
                  <button
                    type="button"
                    className="btn btn-outline-secondary btn-sm"
                    disabled={page >= pageCount - 1}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {audit.length > 0 && (
        <section className="mt-4" aria-labelledby="live-audit-title">
          <h2 id="live-audit-title" className="h6">
            Recent live-view activity
          </h2>
          <ul className="list-unstyled small mb-0 live-audit">
            {audit.map((entry) => (
              <li key={entry.id}>
                <span className="text-muted">{formatDateTimePKT(entry.created_at)}</span> · <strong>{entry.admin}</strong>{' '}
                {AUDIT_TEXT[entry.action] || entry.action}{' '}
                {entry.session_id ? <strong>{entry.student_name}</strong> : null}
                {entry.session_id ? ' in ' : ' for '}
                {entry.exam_title}
              </li>
            ))}
          </ul>
        </section>
      )}

      {confirm && exam && (
        <ConfirmModal
          title={confirm === 'start' ? 'Start live view?' : 'Stop live view?'}
          confirmLabel={confirm === 'start' ? 'Start live view' : 'Stop live view'}
          confirmVariant={confirm === 'start' ? 'primary' : 'danger'}
          confirmDisabled={busy}
          onConfirm={handleSwitch}
          onCancel={() => setConfirm(null)}
        >
          {confirm === 'start' ? (
            <p className="mb-0">
              Every candidate taking <strong>{exam.title}</strong> will share their camera with
              administrators and see a &ldquo;Live view on&rdquo; badge. Nothing is recorded, and this
              is noted in the audit history.
            </p>
          ) : (
            <p className="mb-0">
              All live camera views for <strong>{exam.title}</strong> end immediately.
            </p>
          )}
        </ConfirmModal>
      )}
    </div>
  )
}

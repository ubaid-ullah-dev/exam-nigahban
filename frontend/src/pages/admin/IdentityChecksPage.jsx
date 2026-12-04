import { useCallback, useEffect, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { approveIdentity, discardLivePhoto, listIdentityChecks } from '../../api/identity'
import { getErrorMessage } from '../../utils/apiError'
import { formatDateTimePKT } from '../../utils/dateFormat'
import { useLiveRefresh } from '../../hooks/useLiveRefresh'
import LoadingState from '../../components/LoadingState'
import ErrorState from '../../components/ErrorState'
import EmptyState from '../../components/EmptyState'
import PageHeader from '../../components/admin/PageHeader'
import FilterTabs from '../../components/admin/FilterTabs'
import TablePagination from '../../components/admin/TablePagination'
import PersonCell from '../../components/admin/PersonCell'
import LivePhotoCompare from '../../components/admin/LivePhotoCompare'

const PAGE_SIZE = 15
const IDENTITY_ALERTS = new Set(['identity_check'])

export const IDENTITY_RESULTS = {
  verified: { label: 'Verified', badge: 'text-bg-success' },
  approved: { label: 'Approved in person', badge: 'text-bg-primary' },
  not_verified: { label: 'Not verified', badge: 'text-bg-danger' },
  not_enrolled: { label: 'No photo on record', badge: 'text-bg-warning' },
  liveness_failed: { label: 'Head turns not completed', badge: 'text-bg-warning' },
  retry: { label: 'Asked to retry', badge: 'text-bg-secondary' },
  rejected: { label: 'Unusable frames', badge: 'text-bg-secondary' },
  recheck_ok: { label: 'Re-check: matched', badge: 'text-bg-success' },
  recheck_mismatch: { label: 'Re-check: different person', badge: 'text-bg-danger' },
  recheck_skipped: { label: 'Re-check: no clear face', badge: 'text-bg-secondary' },
}

const NEEDS_ATTENTION = new Set(['not_verified', 'not_enrolled', 'liveness_failed'])

// Face identity checks before exams. Failed checks arrive live; an
// invigilator who confirms the student another way (ID card, in person)
// approves them here, which lets the student start that exam.
export default function IdentityChecksPage() {
  const { latestAlert } = useOutletContext() ?? {}
  const [filter, setFilter] = useState('attention')
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [approving, setApproving] = useState(null) // the row being approved
  const [remark, setRemark] = useState('')
  const [approveError, setApproveError] = useState('')
  const [saving, setSaving] = useState(false)
  const [photoReady, setPhotoReady] = useState(false)
  const [compared, setCompared] = useState(false)
  const [notice, setNotice] = useState('')

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) {
        setLoading(true)
        setError('')
      }
      try {
        setData(await listIdentityChecks({ result: filter, page, pageSize: PAGE_SIZE }))
      } catch (err) {
        if (!silent) setError(getErrorMessage(err, 'Unable to load identity checks.'))
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [filter, page],
  )

  useEffect(() => {
    load()
  }, [load])

  const refreshInPlace = useCallback(() => load({ silent: true }), [load])
  useLiveRefresh(latestAlert, refreshInPlace, undefined, IDENTITY_ALERTS)

  useEffect(() => {
    if (!notice) return undefined
    const t = setTimeout(() => setNotice(''), 5000)
    return () => clearTimeout(t)
  }, [notice])

  const openApprove = (item) => {
    setApproveError('')
    setRemark('')
    setPhotoReady(false)
    setCompared(false)
    setApproving(item)
  }

  const cancelApprove = () => {
    // The live photo is not needed any more; drop it at once.
    discardLivePhoto({ studentId: approving.student_db_id, examId: approving.exam_id }).catch(() => {})
    setApproving(null)
  }

  const handleApprove = async (e) => {
    e.preventDefault()
    if (!photoReady || !compared) return
    setSaving(true)
    setApproveError('')
    try {
      await approveIdentity({
        studentId: approving.student_db_id,
        examId: approving.exam_id,
        reason: remark.trim() || undefined,
      })
      setNotice(`${approving.student_name} can now start ${approving.exam_title} (approval valid for 60 minutes).`)
      setApproving(null)
      setRemark('')
      refreshInPlace()
    } catch (err) {
      setApproveError(getErrorMessage(err, 'Not saved. Please try again.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <PageHeader
        title="Identity Checks"
        subtitle="Face identity checks before exams. Approve a student in person when their identity is confirmed another way."
      />

      <div className="filter-bar">
        <FilterTabs
          label="Filter identity checks"
          value={filter}
          onChange={(value) => {
            setFilter(value)
            setPage(1)
          }}
          options={[
            { value: 'attention', label: 'Needs attention' },
            { value: 'verified', label: 'Verified' },
            { value: 'approved', label: 'Approved in person' },
            { value: 'rechecks', label: 'During exam' },
            { value: '', label: 'All' },
          ]}
        />
      </div>

      {notice && (
        <div className="alert alert-success py-2 small" role="status">
          {notice}
        </div>
      )}

      {loading && <LoadingState message="Loading identity checks..." />}
      {!loading && error && <ErrorState message={error} onRetry={() => load()} />}
      {!loading && !error && data && data.items.length === 0 && (
        <div className="data-card">
          <EmptyState
            title={filter === 'attention' ? 'Nothing needs attention' : 'No identity checks'}
            message="Checks appear here as students verify their identity before exams that require it."
          />
        </div>
      )}

      {!loading && !error && data && data.items.length > 0 && (
        <div className="data-card">
          <div className="table-responsive">
            <table className="data-table data-table--stack">
              <thead>
                <tr>
                  <th scope="col">Student</th>
                  <th scope="col">Exam</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="data-table__optional">Match</th>
                  <th scope="col" className="data-table__optional">When</th>
                  <th scope="col" className="data-table__actions">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => {
                  const meta = IDENTITY_RESULTS[item.result] ?? { label: item.result, badge: 'text-bg-secondary' }
                  return (
                    <tr key={item.id}>
                      <td className="data-table__lead">
                        <PersonCell
                          name={item.student_name}
                          secondary={item.student_id}
                          badge={
                            !item.face_enrolled ? (
                              <span className="badge text-bg-light text-dark border">No photo</span>
                            ) : null
                          }
                        />
                      </td>
                      <td data-label="Exam">{item.exam_title}</td>
                      <td data-label="Result">
                        <span>
                          <span className={`badge ${meta.badge}`}>{meta.label}</span>
                          {item.reason && <span className="status-note">{item.reason}</span>}
                          {item.reviewed_by && <span className="status-note">by {item.reviewed_by}</span>}
                        </span>
                      </td>
                      <td data-label="Match" className="data-table__optional">
                        {item.score == null ? '—' : `${Math.round(item.score * 100)}%`}
                      </td>
                      <td data-label="When" className="data-table__optional">
                        {formatDateTimePKT(item.created_at)}
                      </td>
                      <td className="data-table__actions">
                        {NEEDS_ATTENTION.has(item.result) && (
                          <button
                            type="button"
                            className="btn btn-sm btn-outline-primary"
                            onClick={() => openApprove(item)}
                          >
                            Approve in person
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <TablePagination
            page={data.page}
            totalPages={data.total_pages}
            total={data.total}
            pageSize={PAGE_SIZE}
            onPrevious={() => setPage((p) => Math.max(1, p - 1))}
            onNext={() => setPage((p) => Math.min(data.total_pages, p + 1))}
          />
        </div>
      )}

      {approving && (
        <div className="modal-backdrop-manual" role="dialog" aria-modal="true" aria-labelledby="approve-title">
          <form className="modal-dialog modal-lg" style={{ margin: 0 }} onSubmit={handleApprove}>
            <div className="modal-content">
              <div className="modal-header">
                <h5 className="modal-title" id="approve-title">
                  Approve {approving.student_name}?
                </h5>
              </div>
              <div className="modal-body">
                <p className="small mb-3">
                  A live photo is taken from the student&apos;s camera on the System check page.
                  Compare it with the photo on record and check their student ID card. They can then
                  start <strong>{approving.exam_title}</strong> within the next 60 minutes. This
                  approval is recorded with your name.
                </p>
                <LivePhotoCompare
                  studentId={approving.student_db_id}
                  examId={approving.exam_id}
                  faceEnrolled={approving.face_enrolled}
                  onReadyChange={(ready) => {
                    setPhotoReady(ready)
                    if (!ready) setCompared(false)
                  }}
                />
                <label className="form-check small my-3" htmlFor="approve-compared">
                  <input
                    id="approve-compared"
                    type="checkbox"
                    className="form-check-input"
                    checked={compared}
                    onChange={(e) => setCompared(e.target.checked)}
                    disabled={!photoReady || saving}
                  />
                  <span className="form-check-label">
                    The person in the live photo is the student, and I have checked their ID card.
                  </span>
                </label>
                <input
                  type="text"
                  className="form-control form-control-sm"
                  maxLength={255}
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                  placeholder="Remarks (optional) - default: Identity confirmed in person by the invigilator"
                  aria-label="Remarks (optional)"
                  disabled={saving}
                />
                {approveError && (
                  <div className="alert alert-danger py-2 small mt-3 mb-0" role="alert">
                    {approveError}
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={cancelApprove} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={saving || !photoReady || !compared}>
                  {saving ? 'Saving…' : 'Approve'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}

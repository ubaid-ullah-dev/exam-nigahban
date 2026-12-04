import { useEffect, useRef, useState } from 'react'
import {
  deleteFacePhoto,
  fetchFacePhotoBlob,
  getFacePhotoStatus,
  uploadFacePhoto,
} from '../../api/students'
import { getErrorMessage } from '../../utils/apiError'
import { imageFileToJpegBase64 } from '../../utils/imageToJpeg'
import { formatDateTimePKT } from '../../utils/dateFormat'

// The student's reference photo for the face identity check. Changes are
// saved immediately (separately from the rest of the edit form), and the
// server checks the photo before accepting it: one clear, front-facing face.
export default function FacePhotoField({ studentId, onChange }) {
  const [status, setStatus] = useState(null) // { enrolled, quality, uploaded_at }
  const [previewUrl, setPreviewUrl] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const fileInput = useRef(null)

  const loadPreview = async () => {
    try {
      const blob = await fetchFacePhotoBlob(studentId)
      setPreviewUrl((old) => {
        if (old) URL.revokeObjectURL(old)
        return URL.createObjectURL(blob)
      })
    } catch {
      setPreviewUrl(null)
    }
  }

  useEffect(() => {
    let cancelled = false
    getFacePhotoStatus(studentId)
      .then((data) => {
        if (cancelled) return
        setStatus(data)
        if (data.enrolled) loadPreview()
      })
      .catch((err) => !cancelled && setError(getErrorMessage(err, 'Unable to load the photo status.')))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentId])

  useEffect(() => () => previewUrl && URL.revokeObjectURL(previewUrl), [previewUrl])

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const base64 = await imageFileToJpegBase64(file)
      const data = await uploadFacePhoto(studentId, base64)
      setStatus(data)
      await loadPreview()
      setNotice('Photo saved. The student can now pass the identity check.')
      onChange?.(true)
    } catch (err) {
      setError(err?.response ? getErrorMessage(err, 'The photo was not accepted.') : err.message)
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await deleteFacePhoto(studentId)
      setStatus({ enrolled: false })
      setPreviewUrl(null)
      setConfirmRemove(false)
      setNotice('Photo removed.')
      onChange?.(false)
    } catch (err) {
      setError(getErrorMessage(err, 'Unable to remove the photo.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="face-photo-field" aria-labelledby="face-photo-title">
      <h3 id="face-photo-title" className="h6 mb-1">
        Face photo (identity check)
      </h3>
      <p className="small text-muted mb-3">
        A recent, front-facing photo with only the student in it and good light. Saved
        immediately; used only to confirm this student before exams that require it.
      </p>
      <div className="d-flex flex-wrap align-items-start gap-3">
        <div className="face-photo-field__preview">
          {previewUrl ? (
            <img src={previewUrl} alt="Enrolled face photo" />
          ) : (
            <span className="small text-muted">{status === null ? 'Loading…' : 'No photo'}</span>
          )}
        </div>
        <div className="d-flex flex-column gap-2">
          <span
            className={`badge align-self-start ${status?.enrolled ? 'text-bg-success' : 'text-bg-secondary'}`}
          >
            {status?.enrolled ? 'Enrolled' : 'Not enrolled'}
          </span>
          {status?.enrolled && status.uploaded_at && (
            <span className="small text-muted">Uploaded {formatDateTimePKT(status.uploaded_at)}</span>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="d-none"
            onChange={handleFile}
          />
          <div className="d-flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-sm btn-outline-primary"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              {busy ? 'Checking…' : status?.enrolled ? 'Replace photo' : 'Upload photo'}
            </button>
            {status?.enrolled &&
              (confirmRemove ? (
                <>
                  <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={handleRemove}>
                    Confirm remove
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-link text-decoration-none"
                    onClick={() => setConfirmRemove(false)}
                  >
                    Keep
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-danger"
                  disabled={busy}
                  onClick={() => setConfirmRemove(true)}
                >
                  Remove
                </button>
              ))}
          </div>
        </div>
      </div>
      {error && (
        <div className="alert alert-danger py-2 small mt-3 mb-0" role="alert">
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="alert alert-success py-2 small mt-3 mb-0" role="status">
          {notice}
        </div>
      )}
    </section>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { getLivePhoto, requestLivePhoto } from '../../api/identity'
import { fetchFacePhotoBlob } from '../../api/students'
import { getErrorMessage } from '../../utils/apiError'
import { formatDateTimePKT } from '../../utils/dateFormat'

const POLL_MS = 2000
// The student's page asks every 3 s; past this, something is wrong there.
const GIVE_UP_MS = 60000

// The photo on record beside a fresh camera photo from the student's
// System check page, so an in-person approval is never given blindly.
// Calls onReadyChange(true) once the live photo is showing.
export default function LivePhotoCompare({ studentId, examId, faceEnrolled, onReadyChange }) {
  const [enrolledUrl, setEnrolledUrl] = useState(null)
  const [enrolledError, setEnrolledError] = useState('')
  const [live, setLive] = useState(null) // { image_base64, captured_at, score }
  const [phase, setPhase] = useState('requesting') // requesting | waiting | ready | timeout | error
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const readyRef = useRef(onReadyChange)
  readyRef.current = onReadyChange

  useEffect(() => {
    if (!faceEnrolled) return undefined
    let url = null
    let cancelled = false
    fetchFacePhotoBlob(studentId)
      .then((blob) => {
        if (cancelled) return
        url = URL.createObjectURL(blob)
        setEnrolledUrl(url)
      })
      .catch(() => {
        if (!cancelled) setEnrolledError('The photo on record could not be loaded.')
      })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [studentId, faceEnrolled])

  useEffect(() => {
    let cancelled = false
    let timer = null
    const startedAt = Date.now()
    setLive(null)
    setError('')
    setPhase('requesting')
    readyRef.current?.(false)

    const poll = async () => {
      try {
        const photo = await getLivePhoto({ studentId, examId })
        if (cancelled) return
        if (photo.ready) {
          setLive(photo)
          setPhase('ready')
          readyRef.current?.(true)
          return
        }
        if (Date.now() - startedAt > GIVE_UP_MS) {
          setPhase('timeout')
          return
        }
      } catch {
        // A dropped request; keep trying until GIVE_UP_MS.
      }
      if (!cancelled) timer = setTimeout(poll, POLL_MS)
    }

    requestLivePhoto({ studentId, examId })
      .then(() => {
        if (cancelled) return
        setPhase('waiting')
        timer = setTimeout(poll, POLL_MS)
      })
      .catch((err) => {
        if (cancelled) return
        setPhase('error')
        setError(getErrorMessage(err, 'The photo could not be requested.'))
      })
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [studentId, examId, attempt])

  const askAgain = useCallback(() => setAttempt((n) => n + 1), [])

  return (
    <div className="live-photo-compare">
      <div className="live-photo-compare__grid">
        <figure className="live-photo-compare__item">
          <div className="live-photo-compare__frame">
            {enrolledUrl ? (
              <img src={enrolledUrl} alt="Photo on record" />
            ) : (
              <span className="live-photo-compare__placeholder">
                {!faceEnrolled ? 'No photo on record' : enrolledError || 'Loading…'}
              </span>
            )}
          </div>
          <figcaption>Photo on record</figcaption>
        </figure>

        <figure className="live-photo-compare__item">
          <div className="live-photo-compare__frame">
            {phase === 'ready' && live ? (
              <img src={`data:image/jpeg;base64,${live.image_base64}`} alt="Live camera photo" />
            ) : (
              <span className="live-photo-compare__placeholder" role="status">
                {phase === 'timeout'
                  ? 'No photo received.'
                  : phase === 'error'
                    ? error
                    : 'Waiting for the student’s camera…'}
              </span>
            )}
          </div>
          <figcaption>
            Live photo
            {phase === 'ready' && live?.captured_at && (
              <span className="text-muted"> · {formatDateTimePKT(live.captured_at)}</span>
            )}
          </figcaption>
        </figure>
      </div>

      {phase === 'ready' && live?.score != null && (
        <p className="small text-muted mb-2">
          Face match: <strong>{Math.round(live.score * 100)}%</strong>. A hint only; compare the faces
          yourself.
        </p>
      )}
      {phase === 'timeout' && (
        <p className="small text-danger mb-2">
          The student must be on the System check page of this exam with the camera on.
        </p>
      )}
      {(phase === 'ready' || phase === 'timeout' || phase === 'error') && (
        <button type="button" className="btn btn-sm btn-outline-secondary" onClick={askAgain}>
          {phase === 'ready' ? 'Take a new photo' : 'Ask again'}
        </button>
      )}
    </div>
  )
}

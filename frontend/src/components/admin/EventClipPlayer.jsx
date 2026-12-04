import { useEffect, useState } from 'react'
import { fetchEventClipBlob } from '../../api/monitoring'
import { getStatusCode } from '../../utils/apiError'

// The ~10 s camera clip of an eye-gaze violation (about 7 s before the
// trigger and 3 s after). Loaded with the admin's token, so not a plain
// <video src>; every fetch is logged server-side as a view. Ignoring the
// violation deletes the clip on the server.
export default function EventClipPlayer({ eventId }) {
  const [url, setUrl] = useState(null)
  const [state, setState] = useState('loading') // loading | ready | none | error

  useEffect(() => {
    let cancelled = false
    let objectUrl = null
    fetchEventClipBlob(eventId)
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
        setState('ready')
      })
      .catch((err) => {
        if (!cancelled) setState(getStatusCode(err) === 404 ? 'none' : 'error')
      })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [eventId])

  if (state === 'loading') return <p className="text-muted small mb-0">Loading the clip…</p>
  if (state === 'none') {
    return (
      <p className="text-muted small mb-0">
        No clip for this violation (still uploading, ignored, or not recorded on this browser).
      </p>
    )
  }
  if (state === 'error') return <p className="text-danger small mb-0">Unable to load the clip.</p>

  return (
    <div className="event-clip">
      <video className="event-clip__video" src={url} controls playsInline preload="metadata">
        <track kind="captions" />
      </video>
      <p className="event-clip__note">
        About 7 s before and 3 s after the detection. Deleted automatically if you ignore this
        violation.
      </p>
    </div>
  )
}

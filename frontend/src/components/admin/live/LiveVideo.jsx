import { useEffect, useRef } from 'react'
import { WATCH_REASONS } from '../../../monitoring/liveViewer'

// A muted, auto-playing video element for a live MediaStream, with a
// placeholder while connecting or when the candidate is unavailable.
export default function LiveVideo({ stream, status, reason, className = '' }) {
  const videoRef = useRef(null)

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream || null
  }, [stream])

  return (
    <div className={`live-video ${className}`}>
      <video ref={videoRef} autoPlay muted playsInline className="live-video__el" />
      {!stream && (
        <span className="live-video__placeholder">
          {status === 'unavailable' ? WATCH_REASONS[reason] || 'Unavailable' : status === 'error' ? 'Connection failed' : 'Connecting…'}
        </span>
      )}
    </div>
  )
}

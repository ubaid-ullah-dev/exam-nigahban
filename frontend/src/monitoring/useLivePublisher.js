import { useEffect, useState } from 'react'
import { TOKEN_KEY } from '../api/client'
import { connectLivePublisher } from './livePublisher'
import { getActiveScreenShare } from './screenShare'
import { getLiveIceServers } from '../api/liveView'
import { LIVE_VIEW } from './constants'

/**
 * Keeps the live-view connection open while `enabled` (an exam that allows
 * live view, a session in progress, the camera on). Returns whether live
 * view is currently ON for this exam and how many admins are watching.
 */
export function useLivePublisher(videoRef, { sessionId, enabled }) {
  const [state, setState] = useState({ liveOn: false, viewers: 0 })

  useEffect(() => {
    if (!enabled || !sessionId) return undefined
    let cancelled = false
    let publisher = null
    getLiveIceServers()
      .catch(() => LIVE_VIEW.iceServers)
      .then((iceServers) => {
        if (cancelled) return
        publisher = connectLivePublisher({
          sessionId,
          token: localStorage.getItem(TOKEN_KEY),
          getCameraStream: () => videoRef.current?.srcObject ?? null,
          // The exam's own entire-screen share, if it has one (never a new request).
          getScreenStream: getActiveScreenShare,
          onStateChange: setState,
          iceServers,
        })
      })
    return () => {
      cancelled = true
      publisher?.close()
      setState({ liveOn: false, viewers: 0 })
    }
  }, [enabled, sessionId, videoRef])

  return state
}

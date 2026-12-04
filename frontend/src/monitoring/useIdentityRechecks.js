import { useCallback, useEffect, useRef } from 'react'
import { sendIdentityRecheck } from '../api/studentExams'
import { captureIdentityFrames } from './identityCapture'

// Silent face identity re-checks during an exam that requires the identity
// check (Exam.require_identity_check):
//   * right after the exam page opens -- when the attempt starts AND when it
//     is resumed after a refresh or reconnect, which skips the pre-exam
//     check -- within FIRST_DELAY_MS (plus a few seconds of jitter),
//   * then periodically every INTERVAL_MS, with a little random jitter so
//     it is not predictable, and
//   * shortly after the face comes back or a second face was seen
//     (`triggerAfterFaceEvent`), when a swap is most likely.
// The server compares the frames with the enrolled photo and raises an
// "Identity Mismatch" violation for the invigilator if they differ; the
// student is never told the outcome. Failures are ignored: re-checks must
// never disturb the exam.
// Long enough for the camera to settle, short enough that a swap at the
// start or on resume is caught almost at once.
export const FIRST_DELAY_MS = 12_000
const FIRST_JITTER_MS = 6_000
export const INTERVAL_MS = 5 * 60_000
const JITTER_MS = 45_000
const AFTER_FACE_EVENT_MS = 5_000
const MIN_GAP_MS = 50_000

export default function useIdentityRechecks({ active, sessionId, videoRef }) {
  const lastSentRef = useRef(0)
  const pendingRef = useRef(null)

  const recheck = useCallback(
    async (trigger) => {
      if (!active || !sessionId) return
      if (Date.now() - lastSentRef.current < MIN_GAP_MS) return
      const frames = await captureIdentityFrames(videoRef.current, 2, 400)
      if (frames.length === 0) return
      lastSentRef.current = Date.now()
      sendIdentityRecheck(sessionId, frames, trigger).catch(() => {})
    },
    [active, sessionId, videoRef],
  )

  useEffect(() => {
    if (!active || !sessionId) return undefined
    let timer
    const schedule = (delay) => {
      timer = setTimeout(async () => {
        await recheck('periodic')
        schedule(INTERVAL_MS + Math.random() * JITTER_MS)
      }, delay)
    }
    schedule(FIRST_DELAY_MS + Math.random() * FIRST_JITTER_MS)
    return () => clearTimeout(timer)
  }, [active, sessionId, recheck])

  useEffect(() => () => clearTimeout(pendingRef.current), [])

  const triggerAfterFaceEvent = useCallback(() => {
    if (!active) return
    clearTimeout(pendingRef.current)
    pendingRef.current = setTimeout(() => recheck('face_returned'), AFTER_FACE_EVENT_MS)
  }, [active, recheck])

  return { triggerAfterFaceEvent }
}

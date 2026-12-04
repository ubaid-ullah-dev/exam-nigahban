import { useEffect, useRef, useState } from 'react'
import { detectFrame, getFaceLandmarker, resetFaceLandmarker } from './faceMonitorService'
import { extractYawPitchDegFromMatrix } from './headPose'
import { createPoseTracker } from './poseTracker'
import { blendshapeScores, createGazeTracker, eyeWidthPx } from './gaze'
import { sampleBrightness } from './frameBrightness'
import { createGazeRuleEngine } from './gazeRuleEngine'
import { createInputActivityTracker } from './inputActivity'
import { gazeAlreadyCovered, markReported } from './recentEvents'
import { buildActiveConditions } from './observation'
import { createTemporalRuleEngine } from './temporalRuleEngine'
import { captureFrameAsJpegBase64 } from './evidenceCapture'
import { DETECTION_INTERVAL_MS, GAZE_RULES } from './constants'

// MediaPipe already gates detections below this threshold internally (see
// faceMonitorService.js); a fixed proxy confidence is used here for the
// same reason documented there — the public FaceLandmarker API does not
// expose a per-frame confidence float outside of blendshapes.
const FRAME_CONFIDENCE = 1.0

/**
 * Runs the browser-side face-monitoring pipeline (MediaPipe detection ->
 * head-pose classification -> temporal rule engine) against a live <video>
 * element while `active` is true, and reports both live status and
 * stabilized monitoring events.
 *
 * UI-facing glue only: no monitoring/business logic lives here beyond
 * wiring the pure engine modules to a requestAnimationFrame loop and a
 * video element.
 *
 * @param {React.RefObject<HTMLVideoElement>} videoRef
 * @param {boolean} active - whether monitoring should be running right now
 * @param {(event: object) => void} onEvent - called with each stabilized
 *   monitoring event emitted by the temporal rule engine
 * @param {{debug?: boolean, gaze?: boolean}} [options] - debug: also report
 *   the live head angles as `pose` (calibration readout only; re-renders
 *   every frame). gaze: run the eye-gaze rule engine (exams with
 *   monitor_eye_gaze on) and report its GAZE_* events through onEvent.
 *   gazeZones: personal zones from the screen calibration (or null).
 */
export function useFaceMonitoring(
  videoRef,
  active,
  onEvent,
  { debug = false, gaze: gazeEnabled = false, gazeZones = null } = {},
) {
  const [status, setStatus] = useState('idle') // idle | loading-model | running | error
  const [observationStatus, setObservationStatus] = useState('no-face') // no-face | single-face | multiple-faces
  const [errorMessage, setErrorMessage] = useState('')
  const [pose, setPose] = useState(null)
  const debugRef = useRef(debug)
  const gazeEnabledRef = useRef(gazeEnabled)
  const gazeEngineRef = useRef(null)
  const inputRef = useRef(null)
  useEffect(() => {
    debugRef.current = debug
  }, [debug])

  useEffect(() => {
    gazeEnabledRef.current = gazeEnabled
  }, [gazeEnabled])

  // Personal zones from the screen calibration (null = defaults).
  useEffect(() => {
    gazeRef.current?.setZones(gazeZones)
  }, [gazeZones])

  // Keyboard/mouse context for the gaze engine, only while it runs.
  useEffect(() => {
    if (!active || !(gazeEnabled || debug)) return undefined
    inputRef.current = createInputActivityTracker()
    return () => {
      inputRef.current?.dispose()
      inputRef.current = null
    }
  }, [active, gazeEnabled, debug])

  const engineRef = useRef(null)
  const poseRef = useRef(null)
  const gazeRef = useRef(null)
  const rafRef = useRef(null)
  const lastRunRef = useRef(0)
  const onEventRef = useRef(onEvent)

  useEffect(() => {
    onEventRef.current = onEvent
  }, [onEvent])

  useEffect(() => {
    if (!engineRef.current) {
      engineRef.current = createTemporalRuleEngine()
    }
    if (!poseRef.current) {
      poseRef.current = createPoseTracker()
    }
    if (!gazeRef.current) {
      gazeRef.current = createGazeTracker()
    }
    if (!gazeEngineRef.current) {
      gazeEngineRef.current = createGazeRuleEngine()
    }
  }, [])

  useEffect(() => {
    if (!active) {
      setStatus('idle')
      return undefined
    }

    let cancelled = false
    setStatus('loading-model')
    setErrorMessage('')

    getFaceLandmarker()
      .then((landmarker) => {
        if (cancelled) return
        setStatus('running')

        const loop = (nowMs) => {
          if (cancelled) return
          const video = videoRef.current

          if (
            video &&
            video.readyState >= 2 &&
            nowMs - lastRunRef.current >= DETECTION_INTERVAL_MS
          ) {
            lastRunRef.current = nowMs
            try {
              const { faceCount, matrix, blendshapes, landmarks } = detectFrame(landmarker, video, nowMs)
              // Pose is only meaningful for exactly one face; otherwise the
              // tracker forgets the frame-to-frame state it was holding.
              let headPose = null
              let gazeReading = null
              if (faceCount === 1 && matrix) {
                const reading = poseRef.current.update(extractYawPitchDegFromMatrix(matrix))
                headPose = reading.label
                // Eye gaze: measured when the exam monitors it, or for
                // the calibration readout.
                if ((gazeEnabledRef.current || debugRef.current) && blendshapes) {
                  gazeReading = gazeRef.current.update({
                    headYawDeg: reading.yawDeg,
                    headPitchDeg: reading.pitchDeg,
                    blendshapes: blendshapeScores(blendshapes),
                    eyeWidth: eyeWidthPx(landmarks, video.videoWidth, video.videoHeight),
                    brightness: sampleBrightness(video),
                  })
                }
                if (debugRef.current) {
                  setPose({
                    ...reading,
                    baseline: poseRef.current.getBaseline(),
                    gaze: gazeReading,
                    gazeScores: gazeEngineRef.current.getScores(),
                  })
                }
              } else {
                poseRef.current.lose()
                gazeRef.current.reset()
                if (debugRef.current) setPose(null)
              }

              setObservationStatus(
                faceCount === 0 ? 'no-face' : faceCount > 1 ? 'multiple-faces' : 'single-face',
              )

              const activeConditions = buildActiveConditions({ faceCount, headPose })
              const events = engineRef.current.observe(
                { activeConditions, confidence: FRAME_CONFIDENCE },
                nowMs,
              )
              // Recorded here as well as on the exam page, so the gaze
              // engine below already sees this frame's head-pose events.
              events.forEach((event) => markReported(event.eventType, nowMs))

              // Eye-gaze engine: a separate instance with its own rules.
              // No single face (none, several) is UNKNOWN for gaze: it is
              // already covered by FACE_ABSENT / MULTIPLE_FACES.
              // The calibration readout runs it too (its page sends nothing).
              if (gazeEnabledRef.current || debugRef.current) {
                events.push(
                  ...gazeEngineRef.current.observe(
                    {
                      label: gazeReading?.label ?? 'UNKNOWN',
                      input: inputRef.current?.recent(nowMs) ?? { typing: false, pointer: false },
                      suppressed: gazeAlreadyCovered(nowMs, GAZE_RULES.duplicateWindowMs),
                    },
                    nowMs,
                  ),
                )
              }

              // Evidence is captured only for a frame that already produced
              // a stabilized event -- never captured on a timer/loop.
              events.forEach((event) => {
                const evidenceImageBase64 = captureFrameAsJpegBase64(video)
                onEventRef.current?.({ ...event, evidenceImageBase64 })
              })
            } catch {
              // A single failed detection frame is not fatal; skip it and
              // let the loop continue on the next frame.
            }
          }

          rafRef.current = requestAnimationFrame(loop)
        }

        rafRef.current = requestAnimationFrame(loop)
      })
      .catch((err) => {
        if (cancelled) return
        setStatus('error')
        setErrorMessage(err?.message || 'Unable to initialize AI monitoring.')
        resetFaceLandmarker()
      })

    return () => {
      cancelled = true
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      engineRef.current?.reset()
      poseRef.current?.reset()
      gazeRef.current?.reset()
      gazeEngineRef.current?.reset()
    }
  }, [active, videoRef])

  return { status, observationStatus, errorMessage, pose }
}

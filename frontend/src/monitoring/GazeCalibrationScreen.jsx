import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { GAZE_CALIBRATION } from './constants'
import { CALIBRATION_TARGETS, zonesFromCalibration } from './gazeCalibration'

const TARGET_TEXT = {
  center: 'Look at the dot in the centre',
  'top-left': 'Look at the dot',
  'top-right': 'Look at the dot',
  'bottom-right': 'Look at the dot',
  'bottom-left': 'Look at the dot',
}

/**
 * Five-dot screen calibration (Phase G3). Full-window overlay; each dot is
 * shown for settleMs (eyes move to it, not recorded) and then holdMs
 * (readings recorded). Uses the live gaze reading the System check page is
 * already producing (`gaze`), so no extra camera work is needed.
 *
 * @param {object|null} gaze - latest gaze reading from useFaceMonitoring
 * @param {(result: object|null) => void} onFinish - zones result, or null if unusable
 * @param {() => void} onCancel
 */
export default function GazeCalibration({ gaze, onFinish, onCancel }) {
  const [index, setIndex] = useState(-1) // -1 = intro
  const [phase, setPhase] = useState('settle') // settle | hold
  const gazeRef = useRef(gaze)
  const samplesRef = useRef({})

  useEffect(() => {
    gazeRef.current = gaze
  }, [gaze])

  // Fullscreen makes the dots sit at the real screen corners (best effort).
  useEffect(() => {
    document.documentElement.requestFullscreen?.().catch(() => {})
    return () => {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (index < 0) return undefined
    if (index >= CALIBRATION_TARGETS.length) {
      onFinish(zonesFromCalibration(samplesRef.current))
      return undefined
    }
    const target = CALIBRATION_TARGETS[index]
    samplesRef.current[target] = []
    setPhase('settle')
    let sampler = null
    const settle = setTimeout(() => {
      setPhase('hold')
      sampler = setInterval(() => {
        const g = gazeRef.current
        if (g && g.label !== 'UNKNOWN' && g.gazeYawDeg != null) {
          samplesRef.current[target].push({ yawDeg: g.gazeYawDeg, pitchDeg: g.gazePitchDeg })
        }
      }, GAZE_CALIBRATION.sampleEveryMs)
    }, GAZE_CALIBRATION.settleMs)
    const next = setTimeout(
      () => setIndex((i) => i + 1),
      GAZE_CALIBRATION.settleMs + GAZE_CALIBRATION.holdMs,
    )
    return () => {
      clearTimeout(settle)
      clearTimeout(next)
      clearInterval(sampler)
    }
  }, [index, onFinish])

  const target = CALIBRATION_TARGETS[index]

  return createPortal(
    <div className="gaze-cal" role="dialog" aria-modal="true" aria-labelledby="gaze-cal-title">
      {index < 0 ? (
        <div className="gaze-cal__intro">
          <h2 id="gaze-cal-title" className="gaze-cal__title">
            Eye calibration
          </h2>
          <p className="gaze-cal__text">
            Five dots will appear, one at a time: in the centre and in each corner of the screen.
            Look at each dot until it moves. It takes about 10 seconds.
          </p>
          <div className="gaze-cal__actions">
            <button type="button" className="btn btn-outline-light" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="btn btn-light" onClick={() => setIndex(0)}>
              Start
            </button>
          </div>
        </div>
      ) : (
        target && (
          <>
            <p id="gaze-cal-title" className="gaze-cal__hint" role="status">
              {TARGET_TEXT[target]} ({index + 1} of {CALIBRATION_TARGETS.length})
            </p>
            <span className={`gaze-cal__dot gaze-cal__dot--${target} gaze-cal__dot--${phase}`} aria-hidden="true" />
          </>
        )
      )}
    </div>,
    document.body,
  )
}

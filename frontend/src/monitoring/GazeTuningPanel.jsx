import { useEffect, useRef, useState } from 'react'
import { GAZE_ZONES_DEG } from './constants'
import { MIN_SAMPLES, TUNING_SCENARIOS, suggestZones } from './gazeTuning'

const RECORD_MS = 4000

// Guided tuning of the eye-gaze limits on real exam hardware (staff test
// mode only, inside the calibration readout). Record each situation for
// 4 seconds; the suggested limits appear once all are recorded.
export default function GazeTuningPanel({ pose }) {
  const [samples, setSamples] = useState({})
  const [recording, setRecording] = useState(null) // scenario id
  const [copied, setCopied] = useState(false)
  const timer = useRef(null)

  // Collect readings while a situation is being recorded.
  useEffect(() => {
    const gaze = pose?.gaze
    if (!recording || !gaze || gaze.label === 'UNKNOWN' || gaze.gazeYawDeg == null) return
    setSamples((s) => ({
      ...s,
      [recording]: [
        ...(s[recording] || []),
        { yawDeg: gaze.gazeYawDeg, pitchDeg: gaze.gazePitchDeg, headYawDeg: pose.yawDeg, eyeYawDeg: gaze.eyeYawDeg },
      ],
    }))
  }, [pose, recording])

  useEffect(() => () => clearTimeout(timer.current), [])

  const record = (id) => {
    setSamples((s) => ({ ...s, [id]: [] }))
    setRecording(id)
    setCopied(false)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setRecording(null), RECORD_MS)
  }

  const result = suggestZones(samples)
  const report = JSON.stringify(
    {
      suggested: result.zones,
      current: GAZE_ZONES_DEG,
      down: result.down,
      side: result.side,
      eyesFlipped: result.flippedEyes,
    },
    null,
    2,
  )

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="gaze-tune">
      <div className="pose-debug__state">
        <strong>Tune the gaze limits</strong>
        <span className="pose-debug__cal">Record each situation for 4 seconds, sitting as a student would.</span>
      </div>
      <ol className="gaze-tune__list">
        {TUNING_SCENARIOS.map((scenario) => {
          const count = (samples[scenario.id] || []).length
          const active = recording === scenario.id
          return (
            <li key={scenario.id} className="gaze-tune__item">
              <div>
                <strong>{scenario.label}</strong>
                <div className="gaze-tune__hint">{scenario.hint}</div>
              </div>
              <span className={`gaze-tune__count${count >= MIN_SAMPLES ? ' gaze-tune__count--ok' : ''}`}>
                {count >= MIN_SAMPLES ? '✓' : `${count}`}
              </span>
              <button
                type="button"
                className={`btn btn-sm ${active ? 'btn-danger' : 'btn-outline-primary'}`}
                disabled={Boolean(recording)}
                onClick={() => record(scenario.id)}
              >
                {active ? 'Recording…' : count ? 'Again' : 'Record'}
              </button>
            </li>
          )
        })}
      </ol>

      {result.problems.map((problem) => (
        <div key={problem} className="alert alert-warning py-2 small mb-2" role="alert">
          {problem}
        </div>
      ))}
      {result.flippedEyes && (
        <div className="alert alert-warning py-2 small mb-2" role="alert">
          Eyes and head disagree on left and right on this computer: the eye direction needs flipping
          (GAZE_EYE_YAW_SIGN). Include this in the report.
        </div>
      )}

      {result.zones ? (
        <div className="gaze-tune__result">
          <p className="mb-1">
            <strong>Suggested limits for this computer</strong>
          </p>
          <table className="table table-sm mb-2">
            <thead>
              <tr>
                <th scope="col"> </th>
                <th scope="col">Edge zone from</th>
                <th scope="col">Off screen from</th>
                <th scope="col">Now</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Down</th>
                <td>{Math.abs(result.zones.downBuffer)}°</td>
                <td>{Math.abs(result.zones.downOff)}°</td>
                <td className="text-muted">
                  {Math.abs(GAZE_ZONES_DEG.downBuffer)}° / {Math.abs(GAZE_ZONES_DEG.downOff)}°
                </td>
              </tr>
              <tr>
                <th scope="row">Left / right</th>
                <td>{result.zones.sideBuffer}°</td>
                <td>{result.zones.sideOff}°</td>
                <td className="text-muted">
                  {GAZE_ZONES_DEG.sideBuffer}° / {GAZE_ZONES_DEG.sideOff}°
                </td>
              </tr>
            </tbody>
          </table>
          <button type="button" className="btn btn-primary btn-sm" onClick={copy}>
            {copied ? 'Copied' : 'Copy report'}
          </button>
          <span className="small text-muted ms-2">Send the copied report to update the limits for everyone.</span>
        </div>
      ) : (
        !result.problems.length && (
          <p className="small text-muted mb-0">Record every situation to see the suggested limits.</p>
        )
      )}
    </div>
  )
}

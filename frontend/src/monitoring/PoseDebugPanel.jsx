import { GAZE_RULES, GAZE_ZONES_DEG, HEAD_POSE_ANGLE_THRESHOLD_DEG } from './constants'
import GazeTuningPanel from './GazeTuningPanel'

const LABELS = {
  CENTER: 'Facing the screen',
  HEAD_LEFT: 'Head left',
  HEAD_RIGHT: 'Head right',
  HEAD_UP: 'Head up',
  HEAD_DOWN: 'Head down',
  LOOKING_AWAY: 'Looking away',
}

const GAZE_LABELS = {
  SCREEN: 'On screen',
  EDGE: 'Edge zone (ignored)',
  OFF_DOWN: 'Off screen: down',
  OFF_LEFT: 'Off screen: left',
  OFF_RIGHT: 'Off screen: right',
  UNKNOWN: 'Unknown',
}

const QUALITY_TEXT = {
  'too-dark': 'too dark',
  'eyes-too-small': 'eyes too small (move closer)',
  'head-turned': 'head turned too far',
  blink: 'blink',
}

// One axis: a centred bar with the threshold marks and the live value.
// softNeg/softPos (optional) mark the start of the ignored edge zone.
function Axis({ name, value, negLabel, posLabel, negLimit, posLimit, softNeg, softPos, range = 40 }) {
  const pct = (deg) => 50 + (Math.max(-range, Math.min(range, deg)) / range) * 50
  const beyond = value <= negLimit || value >= posLimit
  const side = value < 0 ? negLabel : posLabel
  return (
    <div className="pose-debug__axis">
      <div className="pose-debug__row">
        <span>{name}</span>
        <strong className={beyond ? 'pose-debug__hot' : undefined}>
          {Math.abs(value).toFixed(1)}° {Math.abs(value) >= 0.5 ? side : ''}
        </strong>
      </div>
      <div className="pose-debug__track" aria-hidden="true">
        <span className="pose-debug__limit" style={{ left: `${pct(negLimit)}%` }} />
        <span className="pose-debug__limit" style={{ left: `${pct(posLimit)}%` }} />
        {softNeg != null && <span className="pose-debug__soft" style={{ left: `${pct(softNeg)}%` }} />}
        {softPos != null && <span className="pose-debug__soft" style={{ left: `${pct(softPos)}%` }} />}
        <span className="pose-debug__center" />
        <span
          className={`pose-debug__dot${beyond ? ' pose-debug__dot--hot' : ''}`}
          style={{ left: `${pct(value)}%` }}
        />
      </div>
      <div className="pose-debug__scale" aria-hidden="true">
        <span>{negLabel} {Math.abs(negLimit)}°</span>
        <span>{posLabel} {posLimit}°</span>
      </div>
    </div>
  )
}

// Eye gaze (Phase G1): head + eyes combined, with the ignored edge zone
// (dashed) and the off-screen limits (red).
function GazeSection({ gaze, scores }) {
  const z = gaze.zones || GAZE_ZONES_DEG
  const unknown = gaze.label === 'UNKNOWN'
  const offScreen = gaze.label.startsWith('OFF_')
  return (
    <div className="pose-debug__gaze">
      <div className="pose-debug__state">
        <strong>Eye gaze</strong>
        <span
          className={`pose-debug__label${offScreen ? ' pose-debug__label--hot' : ''}${
            unknown ? ' pose-debug__label--muted' : ''
          }`}
        >
          {GAZE_LABELS[gaze.label] || gaze.label}
          {unknown && gaze.reason ? ` (${QUALITY_TEXT[gaze.reason] || gaze.reason})` : ''}
        </span>
      </div>
      {gaze.gazeYawDeg != null && (
        <>
          <Axis
            name="Gaze left / right"
            value={gaze.gazeYawDeg}
            negLabel="left"
            posLabel="right"
            negLimit={-z.sideOff}
            posLimit={z.sideOff}
            softNeg={-z.sideBuffer}
            softPos={z.sideBuffer}
            range={50}
          />
          <Axis
            name="Gaze up / down"
            value={gaze.gazePitchDeg}
            negLabel="down"
            posLabel="up"
            negLimit={z.downOff}
            posLimit={50}
            softNeg={z.downBuffer}
            range={50}
          />
        </>
      )}
      {scores && (
        <p className="pose-debug__note pose-debug__eyes">
          Suspicion (event at {GAZE_RULES.triggerScore}): down {scores.GAZE_DOWN.toFixed(1)} · left{' '}
          {scores.GAZE_LEFT.toFixed(1)} · right {scores.GAZE_RIGHT.toFixed(1)}
        </p>
      )}
      <p className="pose-debug__note pose-debug__eyes">
        Eyes only: {Math.abs(gaze.eyeYawDeg).toFixed(1)}° {gaze.eyeYawDeg < 0 ? 'left' : 'right'},{' '}
        {Math.abs(gaze.eyePitchDeg).toFixed(1)}° {gaze.eyePitchDeg < 0 ? 'down' : 'up'}
      </p>
    </div>
  )
}

/**
 * Calibration readout (see poseDebug.js for when it is shown). Angles are
 * relative to the learned straight-ahead position, exactly as the detector
 * uses them.
 */
export default function PoseDebugPanel({ pose, status }) {
  const t = HEAD_POSE_ANGLE_THRESHOLD_DEG
  return (
    <section className="pose-debug" aria-label="Head angle calibration">
      <header className="pose-debug__head">
        <strong>Head angle calibration</strong>
        <span className="pose-debug__tag">Test mode</span>
      </header>

      {status !== 'running' && <p className="pose-debug__note">Starting the face model…</p>}
      {status === 'running' && !pose && <p className="pose-debug__note">Waiting for one face in view…</p>}

      {status === 'running' && pose && (
        <>
          <div className="pose-debug__state">
            <span className={`pose-debug__label${pose.label === 'CENTER' ? '' : ' pose-debug__label--hot'}`}>
              {LABELS[pose.label] || pose.label}
            </span>
            <span className="pose-debug__cal">
              {pose.calibrated
                ? `Straight ahead learned (${pose.baseline.yawDeg.toFixed(1)}°, ${pose.baseline.pitchDeg.toFixed(1)}°)`
                : 'Learning straight ahead… look at the screen'}
            </span>
          </div>
          <Axis
            name="Left / right"
            value={pose.yawDeg}
            negLabel="left"
            posLabel="right"
            negLimit={t.yawLeft}
            posLimit={t.yawRight}
          />
          <Axis
            name="Up / down"
            value={pose.pitchDeg}
            negLabel="down"
            posLabel="up"
            negLimit={t.pitchDown}
            posLimit={t.pitchUp}
          />

          {pose.gaze && <GazeSection gaze={pose.gaze} scores={pose.gazeScores} />}
          {pose.gaze && <GazeTuningPanel pose={pose} />}
        </>
      )}
    </section>
  )
}

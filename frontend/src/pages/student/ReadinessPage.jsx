import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  checkIdentity,
  getAvailableExam,
  getIdentityChallenge,
  getLivePhotoRequest,
  sendLivePhoto,
  startExam,
} from '../../api/studentExams'
import { captureFrame, captureGuidedFrames } from '../../monitoring/identityCapture'
import { checkApiHealth } from '../../api/system'
import { getErrorMessage } from '../../utils/apiError'
import { parseServerUtc } from '../../utils/liveSummary'
import { verificationTimeLeft } from '../../utils/identityWindow'
import CameraPreview from '../../components/CameraPreview'
import PoseDebugPanel from '../../monitoring/PoseDebugPanel'
import GazeCalibration from '../../monitoring/GazeCalibrationScreen'
import { loadCalibration, saveCalibration } from '../../monitoring/gazeCalibration'
import { isPoseDebugEnabled } from '../../monitoring/poseDebug'
import { useFaceMonitoring } from '../../monitoring/useFaceMonitoring'
import ExamStepper from '../../components/ExamStepper'
import {
  CameraIcon,
  IdentityIcon,
  LightIcon,
  PersonIcon,
  ScreenIcon,
  SignalIcon,
} from '../../components/admin/icons'
import {
  SCREEN_SHARE_ERRORS,
  getActiveScreenShare,
  requestEntireScreenShare,
  screenShareSupported,
} from '../../monitoring/screenShare'

// How often the page asks whether the invigilator wants a live photo.
const LIVE_PHOTO_POLL_MS = 3000

const SHARE_ERROR_MESSAGES = {
  [SCREEN_SHARE_ERRORS.notEntireScreen]:
    'Please choose "Entire screen" in the sharing window, not a tab or a window.',
  [SCREEN_SHARE_ERRORS.unsupported]:
    'This browser cannot share the screen. Please use Google Chrome or Microsoft Edge on a computer.',
  [SCREEN_SHARE_ERRORS.denied]: 'Screen sharing was cancelled. Click "Share entire screen" to try again.',
  default: 'Screen sharing could not be started. Please try again.',
}

const STATE_TEXT = {
  pass: 'Done',
  fail: 'Needs attention',
  pending: 'Waiting',
  active: 'In progress',
  optional: 'Recommended',
}

// One step of the system check: icon, title, status and any action.
function CheckCard({ index, title, Icon, state, children }) {
  return (
    <li className={`check-card check-card--${state}`}>
      <span className="check-card__icon" aria-hidden="true">
        {state === 'pass' ? '\u2713' : <Icon width={20} height={20} />}
      </span>
      <div className="check-card__body">
        <div className="check-card__head">
          <span className="check-card__title">
            <span className="check-card__index">{index}.</span> {title}
          </span>
          <span className={`check-card__state check-card__state--${state}`}>{STATE_TEXT[state]}</span>
        </div>
        {children}
      </div>
    </li>
  )
}

// Events are never sent from the System check page.
function ignoreEvent() {}

export default function ReadinessPage() {
  const { examId } = useParams()
  const navigate = useNavigate()

  const [connectivity, setConnectivity] = useState('checking') // checking | pass | fail
  const [cameraStatus, setCameraStatus] = useState('idle')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState('')
  const [examTitle, setExamTitle] = useState('')
  // Only exams that require it (Exam.require_screen_share) add the
  // screen-sharing checks; every other exam's System Check is unchanged.
  const [requireScreenShare, setRequireScreenShare] = useState(false)
  const [screenShared, setScreenShared] = useState(() => Boolean(getActiveScreenShare()))
  const [shareError, setShareError] = useState('')
  const supportsScreenShare = screenShareSupported()
  // Face identity check (Exam.require_identity_check): the live camera is
  // compared with the student's enrolled photo on the server.
  const videoRef = useRef(null)
  // Calibration readout for staff (see poseDebug.js). No exam session exists
  // on this page, so nothing it sees is recorded.
  const [poseDebug] = useState(() => isPoseDebugEnabled())
  // Optional eye calibration for exams that monitor eye gaze (Phase G3).
  const [monitorEyeGaze, setMonitorEyeGaze] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [calibration, setCalibration] = useState(() => loadCalibration(examId))
  const [calibrationFailed, setCalibrationFailed] = useState(false)
  const gazeNeeded = poseDebug || (monitorEyeGaze && calibrating)
  const { status: poseStatus, pose } = useFaceMonitoring(
    videoRef,
    gazeNeeded && cameraStatus === 'granted',
    ignoreEvent,
    { debug: gazeNeeded, gazeZones: calibration?.zones ?? null },
  )
  const finishCalibration = useCallback(
    (result) => {
      setCalibrating(false)
      if (result) {
        saveCalibration(examId, result)
        setCalibration(result)
        setCalibrationFailed(false)
      } else {
        setCalibrationFailed(true)
      }
    },
    [examId],
  )
  const [requireIdentityCheck, setRequireIdentityCheck] = useState(false)
  const [identity, setIdentity] = useState({ state: 'idle', message: '' }) // idle | checking | verified | retry | not_verified | not_enrolled
  const [identityConsent, setIdentityConsent] = useState(false)
  const [prompt, setPrompt] = useState(null) // center | left | right | done

  const browserSupportsCamera = Boolean(navigator.mediaDevices?.getUserMedia)

  // A verification opens the exam for a few minutes only: count down, and
  // ask again once it runs out instead of letting Begin exam fail.
  const [nowMs, setNowMs] = useState(() => Date.now())
  const verifiedUntilMs = identity.state === 'verified' ? identity.verifiedUntilMs : null
  useEffect(() => {
    if (!verifiedUntilMs) return undefined
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [verifiedUntilMs])
  const verifyWindow = verifiedUntilMs ? verificationTimeLeft(verifiedUntilMs, nowMs) : null
  useEffect(() => {
    if (verifyWindow?.expired) {
      setIdentity({ state: 'retry', message: 'Your verification expired. Please verify again.' })
    }
  }, [verifyWindow?.expired])

  // In-person approval. While the check is not passed, ask every few
  // seconds whether the invigilator wants a live photo (sent once, so they
  // can compare it with the photo on record) or has already approved.
  const [photoSentAt, setPhotoSentAt] = useState(null)
  const cameraReady = cameraStatus === 'granted'
  const awaitingIdentity = requireIdentityCheck && identity.state !== 'verified' && identity.state !== 'checking'
  useEffect(() => {
    if (!awaitingIdentity) return undefined
    let cancelled = false
    let busy = false
    const poll = async () => {
      if (busy) return
      busy = true
      try {
        const status = await getLivePhotoRequest(examId)
        if (cancelled) return
        const approvedUntilMs = parseServerUtc(status.approved_until)
        if (approvedUntilMs && approvedUntilMs > Date.now()) {
          setIdentity({
            state: 'verified',
            message: 'Approved in person by the invigilator.',
            verifiedUntilMs: approvedUntilMs,
            approved: true,
          })
          return
        }
        if (status.requested && cameraReady) {
          const image = captureFrame(videoRef.current)
          if (image) {
            await sendLivePhoto(examId, image)
            if (!cancelled) setPhotoSentAt(Date.now())
          }
        }
      } catch {
        // Try again on the next tick.
      } finally {
        busy = false
      }
    }
    poll()
    const timer = setInterval(poll, LIVE_PHOTO_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [awaitingIdentity, cameraReady, examId])

  useEffect(() => {
    let cancelled = false
    checkApiHealth()
      .then(() => {
        if (!cancelled) setConnectivity('pass')
      })
      .catch(() => {
        if (!cancelled) setConnectivity('fail')
      })
    getAvailableExam(examId)
      .then((exam) => {
        if (cancelled) return
        setExamTitle(exam.title || '')
        setRequireScreenShare(Boolean(exam.require_screen_share))
        setRequireIdentityCheck(Boolean(exam.require_identity_check))
        setMonitorEyeGaze(Boolean(exam.monitor_eye_gaze))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [examId])

  const cameraCheckState =
    cameraStatus === 'granted' ? 'pass' : cameraStatus === 'idle' || cameraStatus === 'requesting' ? 'pending' : 'fail'

  const screenChecksPassed = !requireScreenShare || (supportsScreenShare && screenShared)
  const identityPassed = !requireIdentityCheck || identity.state === 'verified'
  const allChecksPassed =
    browserSupportsCamera &&
    connectivity === 'pass' &&
    cameraStatus === 'granted' &&
    screenChecksPassed &&
    identityPassed

  const handleVerifyIdentity = async () => {
    setIdentity({ state: 'checking', message: '' })
    try {
      const challenge = await getIdentityChallenge(examId)
      const frames = await captureGuidedFrames(videoRef.current, challenge.steps, setPrompt)
      if (frames.length < 3) {
        setIdentity({ state: 'retry', message: 'The camera is not ready yet. Try again in a moment.' })
        return
      }
      setPrompt('done')
      const result = await checkIdentity(examId, { challenge: challenge.token, consent: true, frames })
      setIdentity({
        state: result.result,
        message: result.message,
        verifiedUntilMs: parseServerUtc(result.verified_until),
      })
    } catch (err) {
      setIdentity({
        state: 'retry',
        message: getErrorMessage(err, 'The identity check could not be completed. Please try again.'),
      })
    } finally {
      setPrompt(null)
    }
  }

  const handleShareScreen = async () => {
    setShareError('')
    try {
      await requestEntireScreenShare()
      setScreenShared(true)
    } catch (err) {
      setScreenShared(false)
      setShareError(SHARE_ERROR_MESSAGES[err?.code] ?? SHARE_ERROR_MESSAGES.default)
    }
  }

  const handleBeginExam = async () => {
    setStartError('')
    setStarting(true)
    try {
      await startExam(examId)
      navigate(`/student/exams/${examId}/take`)
    } catch (err) {
      setStartError(getErrorMessage(err, 'Unable to start the exam. Please try again.'))
      setStarting(false)
    }
  }

  const connectionState =
    !browserSupportsCamera || connectivity === 'fail' ? 'fail' : connectivity === 'pass' ? 'pass' : 'pending'
  const screenState = !requireScreenShare
    ? null
    : !supportsScreenShare
      ? 'fail'
      : screenShared
        ? 'pass'
        : 'pending'
  const identityState = !requireIdentityCheck
    ? null
    : identity.state === 'verified'
      ? 'pass'
      : identity.state === 'not_verified' || identity.state === 'not_enrolled'
        ? 'fail'
        : identity.state === 'checking'
          ? 'active'
          : 'pending'
  const states = [connectionState, cameraCheckState, screenState, identityState].filter(Boolean)
  const passedCount = states.filter((state) => state === 'pass').length
  let step = 0

  const allDone = passedCount === states.length

  return (
    <div className="prep-page">
      <Link to={`/student/exams/${examId}/instructions`} className="prep-back">
        &larr; Back to instructions
      </Link>
      <ExamStepper current={2} />

      <article className="prep-panel">
        <header className="prep-panel__intro sc-intro">
          <div>
            <span className="prep-panel__kicker">System check</span>
            <h1 className="prep-panel__title">{examTitle || 'Get ready for your exam'}</h1>
            <p className={`sc-intro__status${allDone ? ' sc-intro__status--done' : ''}`}>
              {allDone ? 'All checks done. You can begin the exam.' : `${passedCount} of ${states.length} checks done`}
            </p>
          </div>
          <div className={`sc-progress${allDone ? ' sc-progress--done' : ''}`}>
            <svg
              className="check-ring"
              viewBox="0 0 44 44"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={states.length}
              aria-valuenow={passedCount}
              aria-label="System check progress"
            >
              <circle className="check-ring__track" cx="22" cy="22" r="18" />
              <circle
                className="check-ring__value"
                cx="22"
                cy="22"
                r="18"
                strokeDasharray={`${(passedCount / states.length) * 113.1} 113.1`}
              />
            </svg>
            <span className="sc-progress__count" aria-hidden="true">
              {allDone ? '\u2713' : `${passedCount}/${states.length}`}
            </span>
          </div>
        </header>

        <section className="prep-rules" aria-labelledby="sc-camera-title">
          <h2 id="sc-camera-title" className="prep-rules__title">
            <span className="prep-rules__icon" aria-hidden="true">
              <CameraIcon width={18} height={18} />
            </span>
            Camera
            <span className={`sc-status${cameraStatus === 'granted' ? ' sc-status--on' : ''}`}>
              <span className="sc-status__dot" aria-hidden="true" />
              {cameraStatus === 'granted' ? 'On' : 'Off'}
            </span>
          </h2>

          <div className="prep-camera">
            <CameraPreview ref={videoRef} onStatusChange={setCameraStatus} variant="hero" />
            <span className="scan-frame" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </span>
            {cameraStatus === 'granted' && <span className="face-guide" aria-hidden="true" />}
            {identity.state === 'checking' && prompt && (
              <div className={`prep-camera__prompt identity-prompt--${prompt}`} role="status">
                {prompt === 'center' && 'Look straight at the camera'}
                {prompt === 'left' && '\u2190 Turn your head to your LEFT'}
                {prompt === 'right' && 'Turn your head to your RIGHT \u2192'}
                {prompt === 'done' && 'Checking\u2026'}
              </div>
            )}
          </div>

          {poseDebug && <PoseDebugPanel pose={pose} status={poseStatus} />}

          <ul className="sc-tips" aria-label="Camera tips">
            <li>
              <LightIcon width={16} height={16} aria-hidden="true" />
              Good light
            </li>
            <li>
              <PersonIcon width={16} height={16} aria-hidden="true" />
              Face in the oval
            </li>
            <li>
              <IdentityIcon width={16} height={16} aria-hidden="true" />
              Only you in view
            </li>
          </ul>
        </section>

        <section className="prep-rules" aria-labelledby="sc-checks-title">
          <h2 id="sc-checks-title" className="prep-rules__title">
            <span className="prep-rules__icon" aria-hidden="true">
              <SignalIcon width={18} height={18} />
            </span>
            Checks
          </h2>
          <ol className="check-list">
            <CheckCard index={++step} title="Connection & browser" Icon={SignalIcon} state={connectionState}>
              <p className="check-card__text">
                {!browserSupportsCamera
                  ? 'This browser cannot use the camera. Use Google Chrome or Microsoft Edge.'
                  : connectivity === 'fail'
                    ? 'Cannot reach the Exam Nigahban server. Check the network and reload the page.'
                    : connectivity === 'pass'
                      ? 'Connected to Exam Nigahban.'
                      : 'Checking the connection\u2026'}
              </p>
            </CheckCard>

            <CheckCard index={++step} title="Camera" Icon={CameraIcon} state={cameraCheckState}>
              <p className="check-card__text">
                {cameraStatus === 'granted'
                  ? 'Camera is on. It stays on for the whole exam.'
                  : cameraCheckState === 'fail'
                    ? 'Camera access is blocked. Allow it from the camera icon in the address bar.'
                    : 'Click \u201cEnable Camera\u201d on the preview and allow access.'}
              </p>
            </CheckCard>

            {requireScreenShare && (
              <CheckCard index={++step} title="Entire-screen sharing" Icon={ScreenIcon} state={screenState}>
                {!supportsScreenShare ? (
                  <p className="check-card__text">
                    This browser cannot share the screen. Use Google Chrome or Microsoft Edge on a
                    computer.
                  </p>
                ) : screenShared ? (
                  <p className="check-card__text">Entire screen shared.</p>
                ) : (
                  <>
                    <p className="check-card__text">
                      Choose <strong>Entire screen</strong> when asked. Screenshots are taken only if
                      you leave the exam screen.
                    </p>
                    {shareError && (
                      <div className="alert alert-danger py-2 small mb-2" role="alert">
                        {shareError}
                      </div>
                    )}
                    <button type="button" className="btn btn-outline-primary btn-sm" onClick={handleShareScreen}>
                      Share entire screen
                    </button>
                  </>
                )}
              </CheckCard>
            )}

            {requireIdentityCheck && (
              <CheckCard index={++step} title="Identity check" Icon={IdentityIcon} state={identityState}>
                {identity.state === 'verified' ? (
                  <p className="check-card__text">
                    {identity.approved ? 'Approved in person by the invigilator.' : 'Identity verified.'}{' '}
                    {verifyWindow ? (
                      <strong>Start the exam within {verifyWindow.label}.</strong>
                    ) : (
                      identity.message
                    )}
                  </p>
                ) : cameraStatus !== 'granted' ? (
                  <p className="check-card__text">Turn the camera on first.</p>
                ) : (
                  <div aria-live="polite">
                    <p className="check-card__text">
                      Look straight at the camera, then turn your head to each side when asked.
                    </p>
                    {identity.state !== 'checking' && (
                      <label className="check-card__consent" htmlFor="identity-consent">
                        <input
                          id="identity-consent"
                          type="checkbox"
                          className="form-check-input"
                          checked={identityConsent}
                          onChange={(e) => setIdentityConsent(e.target.checked)}
                        />
                        <span>
                          I agree that my camera image is compared with my photo on record to confirm
                          my identity. The camera images are not stored.
                        </span>
                      </label>
                    )}
                    {photoSentAt && (
                      <div className="alert alert-info py-2 small mb-2" role="status">
                        The invigilator took a photo from your camera to confirm your identity. Wait
                        here for their approval.
                      </div>
                    )}
                    {identity.message && identity.state !== 'checking' && (
                      <div
                        className={`alert py-2 small mb-2 ${
                          identity.state === 'retry' ? 'alert-warning' : 'alert-danger'
                        }`}
                        role="alert"
                      >
                        {identity.message}
                      </div>
                    )}
                    <button
                      type="button"
                      className="btn btn-outline-primary btn-sm"
                      onClick={handleVerifyIdentity}
                      disabled={identity.state === 'checking' || !identityConsent}
                    >
                      {identity.state === 'checking'
                        ? 'Follow the prompts on the camera\u2026'
                        : identity.state === 'idle'
                          ? 'Verify my identity'
                          : 'Try again'}
                    </button>
                  </div>
                )}
              </CheckCard>
            )}
            {monitorEyeGaze && (
              <CheckCard
                index={++step}
                title="Eye calibration"
                Icon={PersonIcon}
                state={calibration ? 'pass' : 'optional'}
              >
                {calibration ? (
                  <p className="check-card__text">Calibrated for this screen.</p>
                ) : cameraStatus !== 'granted' ? (
                  <p className="check-card__text">Recommended. Turn the camera on first.</p>
                ) : (
                  <>
                    <p className="check-card__text">
                      Recommended: look at five dots on the screen (about 10 seconds), so looking at
                      your screen is never mistaken for looking away.
                    </p>
                    {calibrationFailed && (
                      <div className="alert alert-warning py-2 small mb-2" role="alert">
                        That did not work. Sit in good light, face the camera and follow each dot with
                        your eyes, then try again.
                      </div>
                    )}
                    <button type="button" className="btn btn-outline-primary btn-sm" onClick={() => setCalibrating(true)}>
                      {calibrationFailed ? 'Try again' : 'Calibrate'}
                    </button>
                  </>
                )}
              </CheckCard>
            )}
          </ol>
          {calibrating && (
            <GazeCalibration
              gaze={pose?.gaze ?? null}
              onFinish={finishCalibration}
              onCancel={() => setCalibrating(false)}
            />
          )}

        </section>

        <footer className="prep-panel__foot">
          {startError && (
            <div className="alert alert-danger py-2 small" role="alert">
              {startError}
            </div>
          )}
          <button
            type="button"
            className="btn btn-primary btn-lg w-100 prep-cta"
            disabled={!allChecksPassed || starting}
            onClick={handleBeginExam}
          >
            {starting ? 'Starting exam\u2026' : 'Begin exam'} {!starting && <span aria-hidden="true">&rarr;</span>}
          </button>
          {!allChecksPassed && <p className="check-list__hint">Complete every check above to begin.</p>}
        </footer>
      </article>
    </div>
  )
}

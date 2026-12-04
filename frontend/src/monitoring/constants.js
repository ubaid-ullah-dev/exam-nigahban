// Centralized AI-monitoring configuration for Phase 5 (Face Monitoring).
//
// These are the baseline MVP values documented in the README. Every
// threshold used anywhere in the monitoring engine or UI must come from
// here rather than being hard-coded inline, so recalibration during testing
// only requires touching this one file.

// Detection loop cadence: how often a video frame is actually run through
// the face landmarker. MediaPipe can run faster than this, but sampling at
// ~4-5 fps is enough for temporal rules measured in seconds and keeps CPU
// usage low during a long exam session.
export const DETECTION_INTERVAL_MS = 220

// Degrees beyond which the head is considered turned in a cardinal
// direction, measured from the student's own "straight ahead" (see
// poseTracker.js), not from the camera's 0 deg.
//
// Chosen to sit between normal reading and cheating movements:
//   - left/right 15 deg: reading the screen edges turns the head about
//     8-13 deg (the eyes do most of it); a neighbour's screen or a paper
//     beside the desk needs 30 deg or more.
//   - down 10 deg: reading the bottom of the screen is about 5-8 deg; notes,
//     the lap or a phone are 20-40 deg.
//   - up 12 deg: kept a little wider, since glancing up while thinking is
//     common and innocent.
// Going lower than this starts to flag normal reading, because the face
// model's angle still wobbles by 2-3 deg after smoothing. Check on real exam
// hardware with the calibration readout (see poseDebug.js).
export const HEAD_POSE_ANGLE_THRESHOLD_DEG = {
  yawLeft: -15,
  yawRight: 15,
  pitchUp: 12,
  pitchDown: -10,
}

// Pose tracker (poseTracker.js) tuning.
// A turn ends only once the head is this many degrees back inside the
// threshold, so a head held at the edge is one turn, not many.
export const POSE_HYSTERESIS_DEG = 3
// Moving-average weight of each new frame: 0.5 removes jitter with about
// one frame (~0.2 s) of lag.
export const POSE_SMOOTHING_ALPHA = 0.5
// Frames (~2.6 s at DETECTION_INTERVAL_MS) used to learn the student's
// straight-ahead position at the start of monitoring.
export const POSE_CALIBRATION_FRAMES = 12
// The learned straight-ahead is capped here, so a student cannot "teach"
// the system that looking down is straight ahead.
export const POSE_BASELINE_MAX_DEG = 10
// How fast straight-ahead follows slow posture changes, per centred frame
// (about 45 s to adjust).
export const POSE_BASELINE_ADAPT_RATE = 0.005

// Beyond this larger angle the head/gaze is considered oriented away from
// the screen altogether (LOOKING_AWAY), rather than a moderate directional
// turn. Chosen to be a technically-justified escalation of the same
// yaw/pitch signal already used for the directional rules, not a separate
// unproven detector.
export const LOOKING_AWAY_ANGLE_THRESHOLD_DEG = {
  yaw: 30,
  pitch: 22,
}

// Baseline temporal rules — see the monitoring-rule table in the README. FACE_ABSENT / MULTIPLE_FACES use a "configurable" confidence
// threshold per the spec; 0.5 is the MVP default (face-count based
// conditions are less confidence-sensitive than pose classification).
export const MONITORING_RULES = {
  // Head turns and looking away: a 2 s turn counts, and two of them make a
  // violation, so a single stretch or glance is never reported on its own.
  // A short gap (one or two jittery frames) does not restart the 2 s count.
  // Must match backend/app/db/seed_monitoring_rules.py.
  HEAD_LEFT: {
    minDurationSec: 2,
    requiredOccurrences: 2,
    confidenceThreshold: 0.75,
    severity: 'medium',
    gapToleranceMs: 450,
  },
  HEAD_RIGHT: {
    minDurationSec: 2,
    requiredOccurrences: 2,
    confidenceThreshold: 0.75,
    severity: 'medium',
    gapToleranceMs: 450,
  },
  HEAD_UP: {
    minDurationSec: 2,
    requiredOccurrences: 2,
    confidenceThreshold: 0.75,
    severity: 'medium',
    gapToleranceMs: 450,
  },
  // Looking down (notes, a phone in the lap) is the most common way to
  // cheat on camera, so it is caught sooner: two looks of 2 s each. A short
  // gap (one or two jittery frames) does not restart the 2 s count.
  // Must match HEAD_DOWN in backend/app/db/seed_monitoring_rules.py.
  HEAD_DOWN: {
    minDurationSec: 2,
    requiredOccurrences: 2,
    confidenceThreshold: 0.75,
    severity: 'medium',
    gapToleranceMs: 450,
  },
  LOOKING_AWAY: {
    minDurationSec: 2,
    requiredOccurrences: 2,
    confidenceThreshold: 0.75,
    severity: 'medium',
    gapToleranceMs: 450,
  },
  FACE_ABSENT: { minDurationSec: 3, requiredOccurrences: 1, confidenceThreshold: 0.5, severity: 'high' },
  MULTIPLE_FACES: { minDurationSec: 2, requiredOccurrences: 1, confidenceThreshold: 0.5, severity: 'high' },
}

export const MONITORING_EVENT_TYPES = Object.freeze(Object.keys(MONITORING_RULES))

// Milestone 6 Phase 2 Step 3: mobile-phone detection (YOLOX) temporal rule
// and scheduling interval. Deliberately kept OUT of MONITORING_RULES /
// MONITORING_EVENT_TYPES above (the face-monitoring engine's own rule
// table) -- useMobilePhoneMonitoring.js constructs a second, fully
// independent createTemporalRuleEngine() instance scoped to only this one
// rule, so its state never shares a Map (or anything else) with the face
// engine's. Baseline values are this file's own MOBILE_PHONE row from
// the README's temporal-rule table (~1s persistence, 1
// occurrence, High severity). The confidence bar was lowered from the
// original 0.80: the temporal engine compares this against the MINIMUM
// confidence observed across the whole episode (see temporalRuleEngine.js
// minConfidenceSeen), so at 0.80 a single dipped frame -- motion blur, a
// hand passing over the phone -- discarded an otherwise solid one-second
// sighting. Persistence, not the confidence bar, is what filters noise.
export const MOBILE_PHONE_RULE = {
  // Lowered from 1s so a phone that is only glanced at is still caught.
  //
  // Duration is measured from the FIRST detecting frame, and the YOLOX
  // loop runs every YOLOX_DETECTION_INTERVAL_MS (200ms), so this is really
  // a frame count: 1s required six consecutive detections, 0.5s requires
  // four (0ms, 200, 400, 600). Persistence therefore still does its job as
  // the noise filter -- four consecutive frames is a real sighting, not a
  // flicker -- which matters because the confidence bar is now 0.4 rather
  // than 0.8 and can no longer carry that job alone.
  minDurationSec: 0.5,
  requiredOccurrences: 1,
  confidenceThreshold: 0.4,
  severity: 'high',
}

// YOLOX Worker detection-loop cadence: 200ms, the ~5 FPS rate validated
// end-to-end in Milestone 5.6's real combined-mode browser benchmark (see
// RECOMMENDED_YOLOX_TARGET_FPS in spike/objectDetection/constants.js, that
// benchmark's own source of truth) -- reused as the production value here,
// not re-derived.
export const YOLOX_DETECTION_INTERVAL_MS = 200

// Eye gaze (gaze.js). Phase G1 measures and shows gaze only; no events.
//
// Blendshape scores (0-1) are converted to approximate eye-in-head degrees
// with these ranges. GAZE_EYE_YAW_SIGN flips left/right if calibration on
// real hardware shows the eye and head conventions disagree.
export const GAZE_EYE_YAW_RANGE_DEG = 30
export const GAZE_EYE_PITCH_RANGE_DEG = 25
export const GAZE_EYE_YAW_SIGN = 1
// Zones of the combined (head + eyes) gaze, from the student's straight
// ahead. Between "buffer" and "off" is the ignored edge zone: screen edges,
// keyboard glances, thinking. Only "off" can ever count (Phase G2).
export const GAZE_ZONES_DEG = {
  downBuffer: -12,
  downOff: -20,
  sideBuffer: 18,
  sideOff: 30,
}
// Quality gate: below these the eyes cannot be read reliably, so the frame
// is unknown -- never a violation.
export const GAZE_MIN_EYE_WIDTH_PX = 18
export const GAZE_MAX_HEAD_YAW_DEG = 35
export const GAZE_MIN_BRIGHTNESS = 40
// Both eyes closed at least this much is a blink (ignored).
export const GAZE_BLINK_THRESHOLD = 0.6
export const GAZE_SMOOTHING_ALPHA = 0.5

// Gaze rule engine (gazeRuleEngine.js), Phase G2. A separate engine from
// MONITORING_RULES: it never changes the head-pose, phone or screen rules.
// Suspicion score per direction ("leaky bucket"):
//   + weights.* points per off-screen second, depending on context
//   - drainPerSec points per second while looking at the screen
//   event at triggerScore, then cooldownSec before the same direction again
// With these values: one 2 s glance never reports; a 4 s look down with no
// keyboard/mouse activity does; 4-5 short looks down within ~40 s do.
// Must match the GAZE_* rows in backend/app/db/seed_monitoring_rules.py.
export const GAZE_RULES = {
  triggerScore: 6,
  drainPerSec: 0.1,
  // A look must last this long to count at all (flicker filter).
  minEpisodeSec: 0.6,
  // A blink or jittery frame shorter than this does not end a look.
  gapToleranceMs: 400,
  cooldownSec: 45,
  // Looks counted in an event's explanation (duration, occurrences).
  windowSec: 60,
  // Longest time step counted, so a frozen tab cannot add a burst.
  maxStepMs: 500,
  // Keyboard/mouse activity this recent counts as "active".
  inputWindowMs: 1500,
  // Another engine's event this recent covers the same moment.
  duplicateWindowMs: 10000,
  severity: 'medium',
  weights: {
    normal: 1,
    noInput: 1.5,
    // Looking down while typing is looking at the keyboard.
    downWhileTyping: 0.3,
  },
}

export const GAZE_EVENT_TYPES = Object.freeze(['GAZE_DOWN', 'GAZE_LEFT', 'GAZE_RIGHT'])

// Optional live camera wall (livePublisher.js), Phase L2. Video goes
// straight from the student's browser to the admin's (WebRTC); these are
// the stream sizes. A deployment can replace the connection helpers with
// VITE_LIVE_ICE_SERVERS (JSON), e.g. to add a TURN relay for students on
// other networks. On a lab network a public STUN server is enough.
function liveIceServers() {
  try {
    const raw = import.meta.env.VITE_LIVE_ICE_SERVERS
    if (raw) return JSON.parse(raw)
  } catch {
    // fall through to the default
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }]
}

export const LIVE_VIEW = {
  quality: {
    // Sidebar and grid tiles.
    tile: { height: 240, maxBitrate: 150_000, maxFramerate: 8 },
    // Large view of one candidate.
    peek: { height: 480, maxBitrate: 600_000, maxFramerate: 15 },
    // Live screen in the large view (screen-share exams): readable text,
    // few frames -- a screen changes far less than a face.
    screen: { height: 720, maxBitrate: 900_000, maxFramerate: 5 },
  },
  // Used only if the server's connection helpers cannot be fetched.
  iceServers: liveIceServers(),
  // Keep-alive on the relay connection, so proxies never close it as idle.
  heartbeatMs: 25_000,
  // An admin's stream that fails, or stays disconnected this long, is
  // restarted automatically.
  recoverAfterMs: 8000,
}

// Event clips for eye-gaze violations (clipRecorder.js), Phase G4: about
// 7 s before the trigger and 3 s after (10 s), small and low bit rate
// (~0.3-0.5 MB). Must stay under MAX_EVENT_CLIP_BYTES in
// backend/app/core/monitoring_constants.py.
export const CLIP = {
  preMs: 7000,
  postMs: 3000,
  fps: 8,
  width: 320,
  height: 240,
  jpegQuality: 0.7,
  bitsPerSecond: 250_000,
}

// Five-dot screen calibration (gazeCalibration.js), Phase G3. Optional: if
// skipped or unusable, GAZE_ZONES_DEG is used. The *Range values clamp the
// personal zones so a careless calibration can never make detection
// unreasonably strict or switch it off.
export const GAZE_CALIBRATION = {
  settleMs: 900,
  holdMs: 1100,
  sampleEveryMs: 100,
  minSamplesPerTarget: 3,
  // The eyes must clearly move between the dots.
  minSpreadYawDeg: 6,
  minSpreadPitchDeg: 4,
  // Edge zone starts just past the screen edge...
  bufferMarginDeg: 2,
  // ...off-screen a clear margin beyond it.
  offMarginSideDeg: 12,
  offMarginDownDeg: 8,
  minBufferWidthDeg: 5,
  sideBufferRange: [10, 28],
  sideOffRange: [22, 40],
  downBufferRange: [-20, -6],
  downOffRange: [-30, -15],
}

// Full-screen violation warning on the exam page (ViolationOverlay.jsx).
// Shown once the server has accepted a violation; a violation arriving while
// it shows is still recorded but does not restart it, and after each
// warning there is a quiet period so warnings can never chain-block the
// exam. The exam timer keeps running, so a warning costs at most 3 s.
export const VIOLATION_ALERT_DURATION_MS = 3000
export const VIOLATION_ALERT_COOLDOWN_MS = 10000

// Evidence capture (Phase 6): a single downsized still frame is captured
// only for a frame that already produced a stabilized monitoring event
// above -- never captured continuously. Kept small so upload stays fast
// and well under the backend's server-side size cap.
export const EVIDENCE_CAPTURE_MAX_WIDTH_PX = 480
export const EVIDENCE_JPEG_QUALITY = 0.7

// "Left Exam Screen" (LEFT_EXAM_SCREEN): the exam page stopped being the
// active screen -- another tab, window, app or monitor. Detected from the
// browser's visibility/focus signals (see focusMonitor.js), not the camera.
//
// Must match the LEFT_EXAM_SCREEN row in
// backend/app/db/seed_monitoring_rules.py, which the API re-validates every
// event against: a stricter value there would reject what is sent here.
// confidenceThreshold is 1.0 because the signal is certain, not a model
// score. Severity is medium like the other behaviour-based activities;
// how serious an absence was shows in its recorded duration.
export const FOCUS_RULE = {
  minDurationSec: 2,
  requiredOccurrences: 1,
  confidenceThreshold: 1,
  severity: 'medium',
}

// An absence still going on after this long is reported immediately, so
// administrators see it live instead of only when the student returns.
export const FOCUS_MAX_AWAY_SEC = 60

// How often an ongoing absence is checked against FOCUS_MAX_AWAY_SEC, and
// presence re-checked as a safety net for a missed focus event.
export const FOCUS_CHECK_INTERVAL_MS = 1000

// Screen evidence for LEFT_EXAM_SCREEN on exams that require entire-screen
// sharing (Exam.require_screen_share). Screenshots are taken ONLY while the
// candidate is away from the exam screen: the first about 1 s after they
// leave (once the other tab/window is showing), then every 5 s, at most 6
// per absence. Must match MAX_SCREEN_CAPTURES_PER_EVENT in
// backend/app/core/monitoring_constants.py.
export const SCREEN_CAPTURE_FIRST_DELAY_MS = 1000
export const SCREEN_CAPTURE_INTERVAL_MS = 5000
export const SCREEN_CAPTURE_MAX_PER_ABSENCE = 6
// Readable but light; kept under the backend's 300 KB per-image cap.
export const SCREEN_CAPTURE_MAX_WIDTH_PX = 1280
export const SCREEN_CAPTURE_JPEG_QUALITIES = [0.6, 0.45, 0.3]
export const SCREEN_CAPTURE_MAX_BYTES = 280_000

// SCREEN_SHARE_STOPPED: the candidate stopped sharing their entire screen.
// Must match its row in backend/app/db/seed_monitoring_rules.py.
export const SCREEN_SHARE_STOPPED_RULE = {
  minDurationSec: 0,
  requiredOccurrences: 1,
  confidenceThreshold: 1,
  severity: 'high',
}

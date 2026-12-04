// Captures a few still frames from the live camera for the face identity
// check. Frames are sent once to the server for comparison and are not
// stored there.
const FRAME_COUNT = 3
const FRAME_GAP_MS = 350
const MAX_WIDTH_PX = 640
const JPEG_QUALITY = 0.85

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function captureFrame(video, maxWidth = MAX_WIDTH_PX) {
  if (!video?.videoWidth) return null
  const scale = Math.min(1, maxWidth / video.videoWidth)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(video.videoWidth * scale)
  canvas.height = Math.round(video.videoHeight * scale)
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY).split(',')[1]
}

export async function captureIdentityFrames(video, count = FRAME_COUNT, gapMs = FRAME_GAP_MS) {
  const frames = []
  for (let i = 0; i < count; i += 1) {
    const frame = captureFrame(video)
    if (frame) frames.push(frame)
    if (i < count - 1) await wait(gapMs)
  }
  return frames
}

// Guided capture for the liveness check: straight-on frames, then one frame
// per requested head turn, in the order the server chose. `onPrompt(step)`
// is called before each step ('center', 'left', 'right', then 'done') so the
// page can show the instruction.
const CENTER_SETTLE_MS = 900
const CENTER_FRAMES = 2
// Each head turn is captured three times (about 1.3, 1.7 and 2.1 s after
// the prompt); the server uses the most-turned frame, so turning slowly or
// turning back early does not fail the check.
const TURN_SETTLE_MS = 1300
const TURN_FRAMES = 3
const TURN_FRAME_GAP_MS = 400

export async function captureGuidedFrames(video, steps, onPrompt = () => {}) {
  const frames = []
  onPrompt('center')
  await wait(CENTER_SETTLE_MS)
  for (const image of await captureIdentityFrames(video, CENTER_FRAMES, 300)) {
    frames.push({ step: 'center', image })
  }
  for (const step of steps) {
    onPrompt(step)
    await wait(TURN_SETTLE_MS)
    for (const image of await captureIdentityFrames(video, TURN_FRAMES, TURN_FRAME_GAP_MS)) {
      frames.push({ step, image })
    }
  }
  onPrompt('done')
  return frames
}

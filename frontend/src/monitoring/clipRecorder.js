// Short event clips for eye-gaze violations (Phase G4).
//
// While an exam with eye-gaze monitoring runs, the browser keeps the LAST
// FEW SECONDS of small camera frames in memory (320x240, 8 per second,
// ~0.8 MB). Nothing is saved or sent while no violation happens; older
// frames are simply dropped.
//
// When a gaze event fires, captureClip() waits for CLIP.postMs more, then
// turns the frames from (trigger - preMs) to (trigger + postMs) into one
// small video (WebM, or MP4 where WebM is unavailable) with a time stamp on
// each frame. Encoding replays the frames in real time on a hidden canvas,
// so it takes about as long as the clip; the exam is not affected.

import { CLIP } from './constants'

export function pickClipMimeType(isSupported = (t) => globalThis.MediaRecorder?.isTypeSupported?.(t)) {
  const candidates = ['video/webm;codecs=vp8', 'video/webm', 'video/mp4']
  return candidates.find((type) => isSupported(type)) ?? null
}

/** Frames between from and to (ms, inclusive), oldest first. Pure. */
export function selectFrames(frames, fromMs, toMs) {
  return frames.filter((f) => f.t >= fromMs && f.t <= toMs)
}

/** Drops frames older than keepMs before now. Pure, returns a new array. */
export function trimFrames(frames, nowMs, keepMs) {
  return frames.filter((f) => nowMs - f.t <= keepMs)
}

function stampText(ms) {
  return `Exam Nigahban  ${new Date(ms).toLocaleTimeString()}`
}

/**
 * @param {HTMLVideoElement} video
 * @returns {{start(): void, stop(): void, captureClip(): Promise<{blob: Blob, durationMs: number}|null>}}
 */
export function createClipRecorder(video, cfg = CLIP) {
  const canvas = document.createElement('canvas')
  canvas.width = cfg.width
  canvas.height = cfg.height
  const ctx = canvas.getContext('2d')
  let frames = [] // { t: epoch ms, blob: JPEG }
  let timer = null

  function grab() {
    if (!video || video.readyState < 2) return
    const t = Date.now()
    ctx.drawImage(video, 0, 0, cfg.width, cfg.height)
    canvas.toBlob(
      (blob) => {
        if (!blob) return
        frames.push({ t, blob })
        // Enough for a clip whose "after" part is still being collected.
        frames = trimFrames(frames, Date.now(), cfg.preMs + cfg.postMs + 1000)
      },
      'image/jpeg',
      cfg.jpegQuality,
    )
  }

  async function encode(selected) {
    const mimeType = pickClipMimeType()
    if (!mimeType || selected.length < 2) return null
    const out = document.createElement('canvas')
    out.width = cfg.width
    out.height = cfg.height
    const octx = out.getContext('2d')
    const stream = out.captureStream(cfg.fps)
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: cfg.bitsPerSecond })
    const chunks = []
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    const done = new Promise((resolve) => {
      recorder.onstop = resolve
    })

    recorder.start()
    const frameMs = 1000 / cfg.fps
    for (const frame of selected) {
      const bitmap = await createImageBitmap(frame.blob)
      octx.drawImage(bitmap, 0, 0, cfg.width, cfg.height)
      bitmap.close?.()
      octx.fillStyle = 'rgba(0, 0, 0, 0.55)'
      octx.fillRect(0, cfg.height - 18, cfg.width, 18)
      octx.fillStyle = '#fff'
      octx.font = '11px sans-serif'
      octx.fillText(stampText(frame.t), 6, cfg.height - 5)
      await new Promise((r) => setTimeout(r, frameMs))
    }
    recorder.stop()
    await done
    stream.getTracks().forEach((track) => track.stop())
    const type = mimeType.split(';')[0]
    return { blob: new Blob(chunks, { type }), durationMs: Math.round(selected.length * frameMs) }
  }

  return {
    start() {
      if (timer) return
      timer = setInterval(grab, 1000 / cfg.fps)
    },
    stop() {
      clearInterval(timer)
      timer = null
      frames = []
    },
    /** Clip around "now": preMs before, postMs after. Resolves null if not possible. */
    async captureClip() {
      const triggerMs = Date.now()
      await new Promise((r) => setTimeout(r, cfg.postMs))
      const selected = selectFrames(frames, triggerMs - cfg.preMs, triggerMs + cfg.postMs)
      try {
        return await encode(selected)
      } catch {
        return null // a failed clip never affects the recorded event
      }
    },
  }
}

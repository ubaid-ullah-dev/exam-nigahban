// Mean brightness (0-255) of the current video frame, measured on a tiny
// 32x24 copy so it costs almost nothing. Used by the gaze quality gate:
// in a dark room the eye signals are unreliable, so those frames are
// treated as unknown instead of as looking away.

let canvas = null
let context = null

export function sampleBrightness(video) {
  try {
    if (!canvas) {
      canvas = document.createElement('canvas')
      canvas.width = 32
      canvas.height = 24
      context = canvas.getContext('2d', { willReadFrequently: true })
    }
    context.drawImage(video, 0, 0, 32, 24)
    const { data } = context.getImageData(0, 0, 32, 24)
    let sum = 0
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    }
    return sum / (data.length / 4)
  } catch {
    return null // unknown brightness never blocks gaze on its own
  }
}

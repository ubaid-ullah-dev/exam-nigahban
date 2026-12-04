// Converts an image File (JPEG, PNG, WebP...) into a base64 JPEG small
// enough for the API (the server accepts at most 300 KB), keeping enough
// resolution for face matching.
const MAX_SIDE_PX = 1024
const MAX_BYTES = 290_000
const QUALITIES = [0.9, 0.8, 0.7, 0.6]

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('This file is not an image the browser can read.'))
    }
    img.src = url
  })
}

export function base64ByteLength(base64) {
  return Math.floor((base64.length * 3) / 4)
}

export async function imageFileToJpegBase64(file) {
  const img = await loadImage(file)
  const scale = Math.min(1, MAX_SIDE_PX / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.naturalWidth * scale)
  canvas.height = Math.round(img.naturalHeight * scale)
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
  for (const quality of QUALITIES) {
    const base64 = canvas.toDataURL('image/jpeg', quality).split(',')[1]
    if (base64ByteLength(base64) <= MAX_BYTES) return base64
  }
  throw new Error('The photo is too large. Use a smaller photo.')
}

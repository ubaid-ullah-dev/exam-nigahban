import { describe, expect, it } from 'vitest'
import { pickClipMimeType, selectFrames, trimFrames } from '../clipRecorder'
import { CLIP } from '../constants'

const frames = [0, 1000, 2000, 3000, 4000, 5000].map((t) => ({ t }))

describe('clip recorder helpers', () => {
  it('records 7 s before and 3 s after, small and light', () => {
    expect(CLIP.preMs + CLIP.postMs).toBe(10000)
    expect(CLIP.preMs).toBe(7000)
    expect(CLIP.width * CLIP.height).toBe(320 * 240)
    // 10 s at this bit rate stays far under the 2 MB server limit.
    expect((CLIP.bitsPerSecond / 8) * 10).toBeLessThan(2_000_000)
  })

  it('selects the frames inside the clip window', () => {
    expect(selectFrames(frames, 1000, 3000).map((f) => f.t)).toEqual([1000, 2000, 3000])
  })

  it('drops frames older than the buffer', () => {
    expect(trimFrames(frames, 5000, 2000).map((f) => f.t)).toEqual([3000, 4000, 5000])
  })

  it('prefers WebM and falls back to MP4', () => {
    expect(pickClipMimeType(() => true)).toBe('video/webm;codecs=vp8')
    expect(pickClipMimeType((t) => t === 'video/mp4')).toBe('video/mp4')
    expect(pickClipMimeType(() => false)).toBeNull()
  })
})

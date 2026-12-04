import { describe, expect, it } from 'vitest'
import { FIRST_DELAY_MS, INTERVAL_MS } from '../useIdentityRechecks'

describe('identity re-check timing', () => {
  it('checks within about 15 seconds of starting or resuming an exam', () => {
    // First check at FIRST_DELAY_MS plus up to 6 s of jitter.
    expect(FIRST_DELAY_MS + 6000).toBeLessThanOrEqual(18000)
    expect(FIRST_DELAY_MS).toBeGreaterThanOrEqual(8000) // camera has settled
  })

  it('then re-checks about every five minutes', () => {
    expect(INTERVAL_MS).toBe(5 * 60_000)
  })
})

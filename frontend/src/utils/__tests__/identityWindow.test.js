import { describe, expect, it } from 'vitest'
import { verificationTimeLeft } from '../identityWindow'

describe('verificationTimeLeft', () => {
  it('counts down in minutes and seconds', () => {
    expect(verificationTimeLeft(1_000_000 + 272_000, 1_000_000)).toEqual({ seconds: 272, expired: false, label: '4:32' })
    expect(verificationTimeLeft(1_000_000 + 9_500, 1_000_000).label).toBe('0:10')
  })

  it('reports when the window has run out', () => {
    expect(verificationTimeLeft(1_000_000, 1_000_500)).toEqual({ seconds: 0, expired: true, label: '0:00' })
  })

  it('is empty without a deadline', () => {
    expect(verificationTimeLeft(null)).toBeNull()
  })
})

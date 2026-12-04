import { describe, expect, it } from 'vitest'
import { toNotification } from '../adminNotifications'

describe('identity check notifications', () => {
  const base = { type: 'identity_check', check_id: 7, student_name: 'Ahmad Khan', exam_title: 'AI' }

  it('alerts when a face does not match', () => {
    const n = toNotification({ ...base, result: 'not_verified' }, 1)
    expect(n).toMatchObject({
      id: 'identity:7',
      kind: 'identity_check',
      severity: 'high',
      title: 'Identity not verified',
      to: '/admin/identity',
    })
    expect(n.detail).toContain('Ahmad Khan')
  })

  it('alerts when no photo is on record', () => {
    expect(toNotification({ ...base, result: 'not_enrolled' }, 1).title).toBe('No face photo on record')
  })

  it('does not alert for an approval', () => {
    expect(toNotification({ ...base, result: 'approved' }, 1)).toBeNull()
  })
})

describe('identity mismatch label', () => {
  it('names the server-raised violation', async () => {
    const { eventTypeLabel } = await import('../monitoringStatus')
    expect(eventTypeLabel('IDENTITY_MISMATCH')).toBe('Identity Mismatch')
  })
})

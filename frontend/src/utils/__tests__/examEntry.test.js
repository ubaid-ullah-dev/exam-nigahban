import { describe, expect, it } from 'vitest'
import { examActionLabel, examEntryPath } from '../examEntry'

describe('examEntryPath', () => {
  it('sends a new exam to its instructions', () => {
    expect(examEntryPath({ id: 3, session_status: null })).toBe('/student/exams/3/instructions')
    expect(examActionLabel({ id: 3, session_status: null })).toBe('Start Exam')
  })

  it('sends an exam in progress straight back to it', () => {
    expect(examEntryPath({ id: 3, session_status: 'in_progress' })).toBe('/student/exams/3/take')
    expect(examActionLabel({ id: 3, session_status: 'in_progress' })).toBe('Resume Exam')
  })

  it('sends a finished exam to its result', () => {
    for (const status of ['submitted', 'expired', 'cancelled']) {
      expect(examEntryPath({ id: 3, session_status: status })).toBe('/student/exams/3/result')
      expect(examActionLabel({ id: 3, session_status: status })).toBe('View Result')
    }
  })
})

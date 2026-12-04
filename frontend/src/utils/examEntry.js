// Where opening an exam leads, by the student's session status. Shared by
// the exam list and the redirect at /student/exams/:examId, so both always
// agree: not started -> instructions, in progress -> the exam, finished
// (submitted, expired or cancelled) -> the result.
const FINISHED = new Set(['submitted', 'expired', 'cancelled'])

export function examEntryPath(exam) {
  if (exam.session_status === 'in_progress') return `/student/exams/${exam.id}/take`
  if (FINISHED.has(exam.session_status)) return `/student/exams/${exam.id}/result`
  return `/student/exams/${exam.id}/instructions`
}

export function examActionLabel(exam) {
  if (exam.session_status === 'in_progress') return 'Resume Exam'
  if (FINISHED.has(exam.session_status)) return 'View Result'
  return 'Start Exam'
}

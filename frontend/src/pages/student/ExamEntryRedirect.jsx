import { useEffect, useState } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import { getAvailableExam } from '../../api/studentExams'
import { getErrorMessage, getStatusCode } from '../../utils/apiError'
import { examEntryPath } from '../../utils/examEntry'
import LoadingState from '../../components/LoadingState'
import ErrorState from '../../components/ErrorState'

// /student/exams/:examId used to be an overview page. The overview was
// removed; this address is kept so old links and bookmarks still work, and
// sends the student to the right step for their session status.
export default function ExamEntryRedirect() {
  const { examId } = useParams()
  const [exam, setExam] = useState(null)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)

  const load = async () => {
    setError('')
    setNotFound(false)
    try {
      setExam(await getAvailableExam(examId))
    } catch (err) {
      if (getStatusCode(err) === 404) setNotFound(true)
      else setError(getErrorMessage(err, 'Unable to load this exam right now.'))
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId])

  if (notFound) {
    return (
      <ErrorState title="Exam Unavailable" message="This exam does not exist or is not currently active." />
    )
  }
  if (error) return <ErrorState message={error} onRetry={load} />
  if (!exam) return <LoadingState message="Opening exam..." />
  return <Navigate to={examEntryPath(exam)} replace />
}

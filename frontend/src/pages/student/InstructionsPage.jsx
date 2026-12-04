import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { getAvailableExam } from '../../api/studentExams'
import { getErrorMessage, getStatusCode } from '../../utils/apiError'
import LoadingState from '../../components/LoadingState'
import ErrorState from '../../components/ErrorState'
import ExamStepper from '../../components/ExamStepper'
import { ExamStats } from '../../components/student/ExamPrep'
import { CameraIcon, ClockIcon } from '../../components/admin/icons'

export default function InstructionsPage() {
  const { examId } = useParams()
  const navigate = useNavigate()
  const [exam, setExam] = useState(null)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [loading, setLoading] = useState(true)
  const [accepted, setAccepted] = useState(false)

  const load = async () => {
    setLoading(true)
    setError('')
    setNotFound(false)
    try {
      const data = await getAvailableExam(examId)
      setExam(data)

      if (data.session_status === 'in_progress') {
        navigate(`/student/exams/${examId}/take`, { replace: true })
      } else if (
        data.session_status === 'submitted' ||
        data.session_status === 'expired' ||
        data.session_status === 'cancelled'
      ) {
        navigate(`/student/exams/${examId}/result`, { replace: true })
      }
    } catch (err) {
      if (getStatusCode(err) === 404) {
        setNotFound(true)
      } else {
        setError(getErrorMessage(err, 'Unable to load this exam right now.'))
      }
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId])

  if (loading) return <LoadingState message="Loading exam instructions..." />
  if (notFound) {
    return (
      <ErrorState
        title="Exam Unavailable"
        message="This exam does not exist or is not currently active."
      />
    )
  }
  if (error) return <ErrorState message={error} onRetry={load} />
  if (!exam) return null

  const rules = [
    {
      title: 'During the exam',
      Icon: ClockIcon,
      items: [
        'The timer cannot be paused. The exam submits itself when time runs out.',
        'Do not close or refresh this window.',
        'Submitted answers cannot be changed.',
      ],
    },
    {
      title: 'Monitoring',
      Icon: CameraIcon,
      items: [
        'Keep your camera on and your face in view.',
        'Leaving the exam screen is recorded.',
        ...(exam.require_screen_share
          ? [
              'Share your entire screen using Chrome or Edge. Screenshots are taken only while you are away from the exam.',
            ]
          : []),
        ...(exam.require_identity_check
          ? ['Your face is matched with your photo before and during the exam.']
          : []),
        ...(exam.monitor_eye_gaze
          ? [
              'Keep your eyes on the screen. Looking away is monitored, and a short video clip is recorded only when it is detected.',
            ]
          : []),
        ...(exam.allow_live_view
          ? ['Invigilators may view your camera live during this exam. You will see when they can.']
          : []),
        'Video stays on this computer, and a person reviews every alert.',
      ],
    },
  ]

  return (
    <div className="prep-page">
      <Link to="/student/exams" className="prep-back">
        &larr; Back to my exams
      </Link>
      <ExamStepper current={1} />

      <article className="prep-panel">
        <header className="prep-panel__intro">
          <span className="prep-panel__kicker">Exam instructions</span>
          <h1 className="prep-panel__title">{exam.title}</h1>
          <ExamStats exam={exam} />
        </header>

        {rules.map(({ title, Icon, items }) => (
          <section key={title} className="prep-rules" aria-labelledby={`rules-${title}`}>
            <h2 id={`rules-${title}`} className="prep-rules__title">
              <span className="prep-rules__icon" aria-hidden="true">
                <Icon width={18} height={18} />
              </span>
              {title}
            </h2>
            <ul className="prep-rules__list">
              {items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </section>
        ))}

        <footer className="prep-panel__foot">
          <label className="prep-agree__check" htmlFor="acceptTerms">
            <input
              className="form-check-input"
              type="checkbox"
              id="acceptTerms"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            <span>
              I will complete this exam on my own, without help or unauthorised materials, and I
              agree to camera monitoring.
            </span>
          </label>
          <button
            type="button"
            className="btn btn-primary btn-lg w-100 prep-cta"
            disabled={!accepted}
            onClick={() => navigate(`/student/exams/${examId}/readiness`)}
          >
            Continue to system check <span aria-hidden="true">&rarr;</span>
          </button>
        </footer>
      </article>
    </div>
  )
}

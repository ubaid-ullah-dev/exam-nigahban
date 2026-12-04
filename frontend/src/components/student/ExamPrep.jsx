import {
  CameraIcon,
  ClockIcon,
  FileIcon,
  IdentityIcon,
  QuestionsIcon,
  ScreenIcon,
  ShieldAlertIcon,
} from '../admin/icons'

// Shared building blocks for the student's path into an exam (Instructions,
// System check), so the pages read as one designed flow.

function factsFor(exam) {
  return [
    { Icon: ClockIcon, label: 'Duration', value: `${exam.duration_minutes} min` },
    exam.content_type === 'ispring'
      ? { Icon: FileIcon, label: 'Format', value: 'iSpring quiz' }
      : { Icon: QuestionsIcon, label: 'Questions', value: exam.question_count ?? '—' },
    { Icon: ShieldAlertIcon, label: 'Monitoring', value: 'AI-assisted' },
  ]
}

// Key numbers in one quiet row, separated by hairlines.
export function ExamStats({ exam }) {
  return (
    <dl className="prep-stats">
      {factsFor(exam).map(({ Icon, label, value }) => (
        <div key={label} className="prep-stat">
          <dt>
            <Icon width={15} height={15} aria-hidden="true" />
            {label}
          </dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function requirementsFor(exam) {
  return [
    { Icon: CameraIcon, label: 'Webcam on throughout' },
    exam.require_screen_share && { Icon: ScreenIcon, label: 'Entire-screen sharing' },
    exam.require_identity_check && { Icon: IdentityIcon, label: 'Face identity check' },
  ].filter(Boolean)
}

export function ExamRequirements({ exam }) {
  return (
    <ul className="prep-reqs" aria-label="What this exam needs">
      {requirementsFor(exam).map(({ Icon, label }) => (
        <li key={label} className="prep-req">
          <Icon width={16} height={16} aria-hidden="true" />
          {label}
        </li>
      ))}
    </ul>
  )
}

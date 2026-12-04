// Progress indicator for the student's path into an exam:
// Instructions -> System check -> Exam. A slim segmented bar
// with the current step named above it. Purely presentational; it does not
// navigate, so it cannot let a student skip a required step.
const STEPS = ['Instructions', 'System check', 'Exam']

export default function ExamStepper({ current }) {
  return (
    <nav className="flow-steps" aria-label={`Step ${current} of ${STEPS.length}: ${STEPS[current - 1]}`}>
      <div className="flow-steps__meta">
        <span className="flow-steps__count">
          Step {current} of {STEPS.length}
        </span>
        <span className="flow-steps__name">{STEPS[current - 1]}</span>
      </div>
      <ol className="flow-steps__track">
        {STEPS.map((label, index) => {
          const step = index + 1
          const state = step < current ? 'done' : step === current ? 'current' : 'upcoming'
          return (
            <li
              key={label}
              className={`flow-steps__seg flow-steps__seg--${state}`}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span className="flow-steps__bar" aria-hidden="true" />
              <span className="flow-steps__label">
                {label}
                {state === 'done' && <span className="visually-hidden"> (completed)</span>}
              </span>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

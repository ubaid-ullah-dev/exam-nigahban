import { useCallback, useEffect, useRef, useState } from 'react'
import { VIOLATION_ALERT_DURATION_MS } from './constants'
import { createViolationAlertGate } from './violationAlert'

/**
 * Drives the full-screen violation warning on the exam page.
 *
 * @returns {{ alert: {id: number, eventType: string} | null, showViolation: (eventType: string) => void }}
 *   `alert` is the warning currently showing; call `showViolation` once the
 *   server has accepted a violation.
 */
export function useViolationAlert() {
  const [alert, setAlert] = useState(null)
  const gateRef = useRef(null)
  const timerRef = useRef(null)
  const idRef = useRef(0)

  if (gateRef.current === null) gateRef.current = createViolationAlertGate()

  const showViolation = useCallback((eventType) => {
    if (!gateRef.current.tryStart(Date.now())) return
    idRef.current += 1
    setAlert({ id: idRef.current, eventType })
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setAlert(null), VIOLATION_ALERT_DURATION_MS)
  }, [])

  useEffect(() => () => clearTimeout(timerRef.current), [])

  return { alert, showViolation }
}

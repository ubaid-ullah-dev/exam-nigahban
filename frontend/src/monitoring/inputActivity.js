// Keyboard and mouse activity on the exam page, used as context by the
// gaze rule engine: someone typing while looking down is looking at the
// keyboard; someone looking down with no keyboard or mouse activity at
// all is more likely looking at something else. Only timestamps are kept --
// never which keys were pressed.

import { GAZE_RULES } from './constants'

export function createInputActivityTracker({ windowMs = GAZE_RULES.inputWindowMs, target = window } = {}) {
  let lastKeyMs = -Infinity
  let lastPointerMs = -Infinity

  const onKey = () => {
    lastKeyMs = performance.now()
  }
  const onPointer = () => {
    lastPointerMs = performance.now()
  }

  target.addEventListener('keydown', onKey, true)
  target.addEventListener('mousemove', onPointer, { capture: true, passive: true })
  target.addEventListener('mousedown', onPointer, true)
  target.addEventListener('wheel', onPointer, { capture: true, passive: true })
  target.addEventListener('touchstart', onPointer, { capture: true, passive: true })

  return {
    /** @returns {{typing: boolean, pointer: boolean}} activity in the last window */
    recent(nowMs = performance.now()) {
      return { typing: nowMs - lastKeyMs <= windowMs, pointer: nowMs - lastPointerMs <= windowMs }
    },
    dispose() {
      target.removeEventListener('keydown', onKey, true)
      target.removeEventListener('mousemove', onPointer, { capture: true })
      target.removeEventListener('mousedown', onPointer, true)
      target.removeEventListener('wheel', onPointer, { capture: true })
      target.removeEventListener('touchstart', onPointer, { capture: true })
    },
  }
}

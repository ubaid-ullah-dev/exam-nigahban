// Eye-gaze rule engine (Phase G2). Pure and framework-free, like
// temporalRuleEngine.js, and a completely separate instance from it: it
// never reads or changes the head-pose, phone or screen rules.
//
// Input per frame: the gaze label from gaze.js ('SCREEN', 'EDGE',
// 'OFF_DOWN', 'OFF_LEFT', 'OFF_RIGHT' or 'UNKNOWN') plus context.
// Output: GAZE_DOWN / GAZE_LEFT / GAZE_RIGHT events.
//
// The core is a "leaky bucket" suspicion score per direction:
//   - every off-screen second adds points (weighted by context),
//   - the score drains while the student looks at the screen,
//   - an event fires when the score reaches the trigger.
// One model covers both patterns that matter:
//   - SUSTAINED: one long look away fills the bucket quickly;
//   - REPEATED:  several short looks add up faster than they drain
//                (the rhythm of reading a phone in the lap);
// while a single normal glance drains away without any event.
//
// Safeguards against false positives:
//   - Flicker filter: a look only counts once it has lasted
//     minEpisodeSec; a shorter one is discarded entirely.
//   - Gap tolerance: a blink or one jittery frame inside a look does not
//     end it.
//   - UNKNOWN frames (dark, eyes too small, blink, head turned too far)
//     neither add nor drain -- a poor camera can never cause an event.
//   - Context: typing during a down-look (looking at the keyboard) counts
//     far less; no keyboard/mouse activity at all counts more.
//   - Duplicates: when the existing engines already reported the same
//     moment (head down, looking away, phone), the gaze event is dropped.
//   - Cooldown after each event, so one behaviour cannot flood the admin.

import { GAZE_RULES } from './constants'

const DIRECTIONS = {
  OFF_DOWN: 'GAZE_DOWN',
  OFF_LEFT: 'GAZE_LEFT',
  OFF_RIGHT: 'GAZE_RIGHT',
}

function createDirectionState() {
  return {
    score: 0,
    // Current look away
    episodeStartMs: null,
    episodeLastOffMs: null,
    pendingPoints: 0,
    committed: false,
    // Completed looks inside the explanation window: { startMs, endMs }
    episodes: [],
    cooldownUntilMs: -Infinity,
  }
}

/**
 * Weight of one off-screen second for a direction, given the context.
 * @param {string} eventType
 * @param {{typing: boolean, pointer: boolean}} input
 */
export function contextWeight(eventType, input, rules = GAZE_RULES) {
  const { weights } = rules
  if (eventType === 'GAZE_DOWN' && input.typing) return weights.downWhileTyping
  if (!input.typing && !input.pointer) return weights.noInput
  return weights.normal
}

/**
 * @param {object} [rules] - see GAZE_RULES in constants.js
 */
export function createGazeRuleEngine(rules = GAZE_RULES) {
  const states = new Map(Object.values(DIRECTIONS).map((type) => [type, createDirectionState()]))
  let lastMs = null

  function endEpisode(state, nowMs) {
    if (state.committed) {
      state.episodes.push({ startMs: state.episodeStartMs, endMs: state.episodeLastOffMs })
    }
    state.episodeStartMs = null
    state.episodeLastOffMs = null
    state.pendingPoints = 0
    state.committed = false
    // Keep only looks inside the explanation window.
    const windowStart = nowMs - rules.windowSec * 1000
    state.episodes = state.episodes.filter((e) => e.endMs >= windowStart)
  }

  function summary(state, nowMs) {
    const windowStart = nowMs - rules.windowSec * 1000
    const looks = state.episodes.filter((e) => e.endMs >= windowStart)
    if (state.committed) looks.push({ startMs: state.episodeStartMs, endMs: state.episodeLastOffMs })
    const offSeconds = looks.reduce((sum, e) => sum + (e.endMs - Math.max(e.startMs, windowStart)) / 1000, 0)
    return { looks: Math.max(1, looks.length), offSeconds }
  }

  /**
   * @param {object} frame
   * @param {string} frame.label - gaze label from gaze.js
   * @param {{typing: boolean, pointer: boolean}} [frame.input]
   * @param {boolean} [frame.suppressed] - another engine already reported
   *   this moment (head down / looking away / phone)
   * @param {number} nowMs
   * @returns {Array<object>} new events
   */
  function observe({ label, input = { typing: false, pointer: false }, suppressed = false }, nowMs) {
    // Time step, capped so a frozen tab cannot add a burst of points.
    const dtSec = lastMs === null ? 0 : Math.min(Math.max(nowMs - lastMs, 0), rules.maxStepMs) / 1000
    lastMs = nowMs
    const events = []

    for (const [offLabel, eventType] of Object.entries(DIRECTIONS)) {
      const state = states.get(eventType)

      if (label === 'UNKNOWN') {
        // Hold everything: no points, no drain, the look is not ended.
        continue
      }

      if (label === offLabel) {
        if (state.episodeStartMs === null) {
          state.episodeStartMs = nowMs
          state.pendingPoints = 0
          state.committed = false
        }
        state.episodeLastOffMs = nowMs
        const points = dtSec * contextWeight(eventType, input, rules)

        if (state.committed) {
          state.score += points
        } else {
          state.pendingPoints += points
          // Flicker filter: the look counts only once it lasts long enough.
          if ((nowMs - state.episodeStartMs) / 1000 >= rules.minEpisodeSec) {
            state.committed = true
            state.score += state.pendingPoints
            state.pendingPoints = 0
          }
        }
      } else {
        // Looking at the screen, the edge zone, or another direction.
        if (state.episodeStartMs !== null && nowMs - state.episodeLastOffMs > rules.gapToleranceMs) {
          endEpisode(state, nowMs)
        }
        if (state.episodeStartMs === null) {
          state.score = Math.max(0, state.score - dtSec * rules.drainPerSec)
        }
      }

      if (state.score >= rules.triggerScore) {
        if (nowMs >= state.cooldownUntilMs && !suppressed) {
          const { looks, offSeconds } = summary(state, nowMs)
          events.push({
            eventType,
            severity: rules.severity,
            confidence: 1,
            durationSeconds: Math.round(offSeconds * 10) / 10,
            occurrences: looks,
            detectedAtMs: nowMs,
          })
          state.cooldownUntilMs = nowMs + rules.cooldownSec * 1000
        }
        // Reported (or already reported by another engine): start over.
        state.score = 0
        state.episodes = []
        if (state.committed) {
          state.episodeStartMs = nowMs
          state.pendingPoints = 0
          state.committed = false
        }
      }
    }

    return events
  }

  function reset() {
    for (const type of states.keys()) states.set(type, createDirectionState())
    lastMs = null
  }

  function getScores() {
    return Object.fromEntries([...states].map(([type, s]) => [type, s.score]))
  }

  return { observe, reset, getScores }
}

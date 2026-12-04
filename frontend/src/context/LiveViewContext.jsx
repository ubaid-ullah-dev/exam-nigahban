import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { TOKEN_KEY } from '../api/client'
import { getLiveIceServers, listLiveCandidates, listLiveExams, startLiveView, stopLiveView } from '../api/liveView'
import { LIVE_VIEW } from '../monitoring/constants'
import { connectLiveViewer } from '../monitoring/liveViewer'
import LivePeekModal from '../components/admin/live/LivePeekModal'

// Shared state for the optional live camera wall across the admin panel:
// one relay connection per tab, the exams that allow live view, the
// candidates of exams where it is ON, and the streams being watched. The
// sidebar panel, the Live View page and the large view all read from here,
// so a candidate shown in two places is still received only once.

const LiveViewContext = createContext(null)

// How often the exam and candidate lists refresh while nothing else
// triggers it (presence changes refresh them at once).
const REFRESH_MS = 15000

export function LiveViewProvider({ children, latestAlert = null }) {
  const [exams, setExams] = useState([])
  const [candidatesByExam, setCandidatesByExam] = useState({})
  const [streams, setStreams] = useState({})
  const [statuses, setStatuses] = useState({})
  // Live screens (screen peek): sessionId -> {stream, unavailable}
  const [screens, setScreens] = useState({})
  const [peek, setPeek] = useState(null)
  const clientRef = useRef(null)
  // What the page wants to watch, kept even before the connection exists
  // (it starts after the connection helpers are fetched) and replayed then.
  const desiredRef = useRef(new Map()) // sessionId -> count
  const qualityRef = useRef(new Map()) // sessionId -> 'peek'
  const refreshTimer = useRef(null)

  const refresh = useCallback(async () => {
    try {
      const list = await listLiveExams()
      setExams(list)
      const live = list.filter((exam) => exam.live_view_on)
      const entries = await Promise.all(
        live.map(async (exam) => [exam.id, await listLiveCandidates(exam.id).catch(() => [])]),
      )
      setCandidatesByExam(Object.fromEntries(entries))
    } catch {
      // The panel simply keeps its last state; the next refresh retries.
    }
  }, [])

  const refreshSoon = useCallback(() => {
    clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(refresh, 400)
  }, [refresh])

  useEffect(() => {
    refresh()
    const interval = setInterval(refresh, REFRESH_MS)
    let cancelled = false
    let client = null
    const onEvent = (event) => {
      if (event.type === 'screen') {
        setScreens((s) => ({
          ...s,
          [event.sessionId]: {
            stream: event.stream,
            unavailable: Boolean(event.unavailable),
          },
        }))
      } else if (event.type === 'stream') {
        setStreams((s) => ({ ...s, [event.sessionId]: event.stream }))
      } else if (event.type === 'status') {
        setStatuses((s) => ({
          ...s,
          [event.sessionId]: { status: event.status, reason: event.reason },
        }))
      } else if (event.type === 'presence' || event.type === 'live_stopped') {
        refreshSoon()
      }
    }
    // The server's connection helpers (STUN/TURN) first, defaults if unavailable.
    getLiveIceServers()
      .catch(() => LIVE_VIEW.iceServers)
      .then((iceServers) => {
        if (cancelled) return
        client = connectLiveViewer({
          token: localStorage.getItem(TOKEN_KEY),
          onEvent,
          iceServers,
        })
        clientRef.current = client
        for (const [sessionId, count] of desiredRef.current) {
          for (let i = 0; i < count; i += 1) client?.watch(sessionId)
        }
        for (const [sessionId, level] of qualityRef.current) client?.setQuality(sessionId, level)
      })
    return () => {
      cancelled = true
      clearInterval(interval)
      clearTimeout(refreshTimer.current)
      client?.close()
      clientRef.current = null
    }
  }, [refresh, refreshSoon])

  // A new violation, review or enforcement action anywhere refreshes the
  // candidates' session summaries straight away (while any exam is live).
  const anyLive = exams.some((exam) => exam.live_view_on)
  useEffect(() => {
    if (latestAlert && anyLive) refreshSoon()
  }, [latestAlert, anyLive, refreshSoon])

  const watch = useCallback((sessionId) => {
    desiredRef.current.set(sessionId, (desiredRef.current.get(sessionId) ?? 0) + 1)
    clientRef.current?.watch(sessionId)
  }, [])
  const unwatch = useCallback((sessionId) => {
    const count = (desiredRef.current.get(sessionId) ?? 0) - 1
    if (count > 0) desiredRef.current.set(sessionId, count)
    else {
      desiredRef.current.delete(sessionId)
      qualityRef.current.delete(sessionId)
    }
    clientRef.current?.unwatch(sessionId)
  }, [])
  const setQuality = useCallback((sessionId, level) => {
    if (level === 'tile') qualityRef.current.delete(sessionId)
    else qualityRef.current.set(sessionId, level)
    clientRef.current?.setQuality(sessionId, level)
  }, [])
  const setScreen = useCallback((sessionId, on) => clientRef.current?.setScreen(sessionId, on), [])

  const setLive = useCallback(
    async (examId, on) => {
      await (on ? startLiveView(examId) : stopLiveView(examId))
      if (!on) setPeek((current) => (current?.examId === examId ? null : current))
      await refresh()
    },
    [refresh],
  )

  // Candidates of every exam where live view is ON, with their exam.
  const liveCandidates = useMemo(
    () =>
      exams
        .filter((exam) => exam.live_view_on)
        .flatMap((exam) =>
          (candidatesByExam[exam.id] || []).map((c) => ({
            ...c,
            examId: exam.id,
            examTitle: exam.title,
            requireScreenShare: exam.require_screen_share,
          })),
        ),
    [exams, candidatesByExam],
  )

  const value = useMemo(
    () => ({
      exams,
      candidatesByExam,
      liveCandidates,
      streams,
      statuses,
      screens,
      watch,
      unwatch,
      setQuality,
      setScreen,
      setLive,
      refresh,
      openPeek: setPeek,
    }),
    [
      exams,
      candidatesByExam,
      liveCandidates,
      streams,
      statuses,
      screens,
      watch,
      unwatch,
      setQuality,
      setScreen,
      setLive,
      refresh,
    ],
  )

  return (
    <LiveViewContext.Provider value={value}>
      {children}
      {peek && <LivePeekModal candidate={peek} onClose={() => setPeek(null)} />}
    </LiveViewContext.Provider>
  )
}

export function useLiveView() {
  return useContext(LiveViewContext)
}

/**
 * Watches one candidate while `active` (e.g. their tile is on screen) and
 * returns { stream, status, reason }.
 */
export function useLiveStream(sessionId, active = true) {
  const live = useLiveView()
  // watch/unwatch are stable, so a new stream elsewhere never restarts this one.
  const { watch, unwatch } = live || {}
  useEffect(() => {
    if (!watch || !active || !sessionId) return undefined
    watch(sessionId)
    return () => unwatch(sessionId)
  }, [watch, unwatch, sessionId, active])
  return {
    stream: live?.streams[sessionId] ?? null,
    ...(live?.statuses[sessionId] ?? { status: 'connecting' }),
  }
}

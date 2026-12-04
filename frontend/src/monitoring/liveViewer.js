// Admin side of the optional live camera wall (Phase L3).
//
// One connection to the server's live relay per admin tab. Each watched
// candidate gets its own receive-only WebRTC connection: the student's
// browser offers its camera, this side answers, and the video then flows
// directly between the two browsers. Several parts of the page (sidebar
// tile, grid tile, large view) can watch the same candidate; they share
// one stream through reference counting.

import { API_BASE_URL } from '../api/client'
import { nextReconnectDelay, toWebSocketOrigin } from '../api/studentSessionSocket'
import { LIVE_VIEW } from './constants'
import { parseLiveMessage } from './livePublisher'

export function buildLiveAdminSocketUrl(baseUrl, token) {
  const origin = toWebSocketOrigin(baseUrl).replace(/\/+$/, '')
  return `${origin}/ws/live/admin?token=${encodeURIComponent(token)}`
}

// A refused or ended watch is asked for again after this long, for as long
// as the page still shows that candidate (live view may have just been
// turned on, or the candidate may be reconnecting).
const RETRY_WATCH_MS = 3000

// Plain-language reasons the relay can refuse or end a stream.
export const WATCH_REASONS = {
  offline: 'Not connected',
  live_view_off: 'Live view is off',
  too_many_viewers: 'Too many viewers',
  too_many_streams: 'Too many open views',
  reconnected: 'Reconnecting…',
  not_connected: 'Connecting…',
}

/**
 * @param {object} options
 * @param {string} options.token
 * @param {(event: object) => void} options.onEvent - {type: 'stream', sessionId, stream}
 *   | {type: 'status', sessionId, status, reason?} | {type: 'presence', ...}
 *   | {type: 'live_stopped', examId} | {type: 'connection', open}
 */
export function connectLiveViewer({
  token,
  onEvent,
  WebSocketImpl = globalThis.WebSocket,
  PeerConnectionImpl = globalThis.RTCPeerConnection,
  iceServers = LIVE_VIEW.iceServers,
} = {}) {
  if (!token || !WebSocketImpl || !PeerConnectionImpl) return null

  let socket = null
  let stopped = false
  let attempt = 0
  let reconnectTimer = null
  let open = false
  let heartbeat = null
  // sessionId -> { refs, quality, pc, pendingCandidates, remoteSet }
  const watches = new Map()

  const emit = (event) => onEvent?.(event)
  const send = (message) => {
    if (socket && socket.readyState === WebSocketImpl.OPEN) socket.send(JSON.stringify(message))
  }

  function closePeer(sessionId) {
    const watch = watches.get(sessionId)
    if (!watch?.pc) return
    try {
      watch.pc.close()
    } catch {
      // already closed
    }
    watch.pc = null
    watch.pendingCandidates = []
    watch.remoteSet = false
  }

  function newPeer(sessionId) {
    const watch = watches.get(sessionId)
    closePeer(sessionId)
    const pc = new PeerConnectionImpl({ iceServers })
    watch.pc = pc
    pc.onicecandidate = (event) => {
      if (event.candidate) send({ type: 'signal', session_id: sessionId, data: { candidate: event.candidate } })
    }
    pc.ontrack = (event) => {
      const stream = event.streams?.[0] ?? new MediaStream([event.track])
      if (watch.screenStreamId && stream.id === watch.screenStreamId) {
        emit({ type: 'screen', sessionId, stream })
        return
      }
      emit({ type: 'stream', sessionId, stream })
      emit({ type: 'status', sessionId, status: 'live' })
    }
    pc.onconnectionstatechange = () => {
      clearTimeout(watch.recoverTimer)
      if (pc.connectionState === 'failed') {
        restartWatch(sessionId)
      } else if (pc.connectionState === 'disconnected') {
        // Often recovers by itself (a brief network blip); restart only
        // if it does not.
        watch.recoverTimer = setTimeout(() => {
          if (watch.pc === pc && pc.connectionState !== 'connected') restartWatch(sessionId)
        }, LIVE_VIEW.recoverAfterMs)
      }
    }
    return pc
  }

  async function handleSignal(sessionId, data) {
    const watch = watches.get(sessionId)
    if (!watch || !data || typeof data !== 'object') return
    try {
      if (data.screen === 'unavailable') {
        emit({ type: 'screen', sessionId, stream: null, unavailable: true })
      } else if (data.description?.type === 'offer') {
        // A renegotiation (screen added or removed) keeps the connection;
        // any other offer is a new connection from the student.
        const reuse = data.renegotiate && watch.pc && watch.pc.signalingState !== 'closed'
        if (data.renegotiate) watch.screenStreamId = data.screenStreamId ?? null
        if (data.renegotiate && !data.screenStreamId) emit({ type: 'screen', sessionId, stream: null })
        const pc = reuse ? watch.pc : newPeer(sessionId)
        await pc.setRemoteDescription(data.description)
        watch.remoteSet = true
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        send({ type: 'signal', session_id: sessionId, data: { description: pc.localDescription } })
        for (const candidate of watch.pendingCandidates.splice(0)) await pc.addIceCandidate(candidate)
        if (watch.quality !== 'tile') send({ type: 'quality', session_id: sessionId, level: watch.quality })
      } else if (data.candidate) {
        if (watch.pc && watch.remoteSet) await watch.pc.addIceCandidate(data.candidate)
        else watch.pendingCandidates.push(data.candidate)
      }
    } catch {
      emit({ type: 'status', sessionId, status: 'error', reason: 'Connection failed' })
    }
  }

  function scheduleRetry(sessionId) {
    const watch = watches.get(sessionId)
    if (!watch || watch.retryTimer) return
    watch.retryTimer = setTimeout(() => {
      watch.retryTimer = null
      if (!stopped && open && watches.get(sessionId) === watch) requestWatch(sessionId)
    }, RETRY_WATCH_MS)
  }

  // Tears the stream down and asks the student for a fresh connection.
  function restartWatch(sessionId) {
    const watch = watches.get(sessionId)
    if (!watch) return
    closePeer(sessionId)
    emit({ type: 'stream', sessionId, stream: null })
    emit({ type: 'status', sessionId, status: 'connecting' })
    send({ type: 'unwatch', session_id: sessionId })
    scheduleRetry(sessionId)
  }

  function requestWatch(sessionId) {
    emit({ type: 'status', sessionId, status: 'connecting' })
    send({ type: 'watch', session_id: sessionId })
  }

  function onMessage(event) {
    const message = parseLiveMessage(event.data)
    if (!message) return
    const sessionId = message.session_id
    switch (message.type) {
      case 'hello':
        // (Re)connected: ask again for everything being watched.
        for (const id of watches.keys()) requestWatch(id)
        break
      case 'signal':
        handleSignal(sessionId, message.data)
        break
      case 'error':
      case 'watch_ended':
        if (watches.has(sessionId)) {
          closePeer(sessionId)
          emit({ type: 'stream', sessionId, stream: null })
          emit({ type: 'status', sessionId, status: 'unavailable', reason: message.reason })
          if (message.reason !== 'too_many_viewers') scheduleRetry(sessionId)
        }
        break
      case 'presence':
        emit({ type: 'presence', sessionId, examId: message.exam_id, online: Boolean(message.online) })
        // A candidate who comes back online is watched again automatically.
        if (message.online && watches.has(sessionId)) requestWatch(sessionId)
        break
      case 'live_stopped':
        emit({ type: 'live_stopped', examId: message.exam_id })
        break
      default:
        break
    }
  }

  function scheduleReconnect() {
    if (stopped) return
    reconnectTimer = setTimeout(connect, nextReconnectDelay(attempt))
    attempt += 1
  }

  function connect() {
    if (stopped) return
    try {
      socket = new WebSocketImpl(buildLiveAdminSocketUrl(API_BASE_URL, token))
    } catch {
      scheduleReconnect()
      return
    }
    socket.onopen = () => {
      attempt = 0
      open = true
      clearInterval(heartbeat)
      heartbeat = setInterval(() => send({ type: 'ping' }), LIVE_VIEW.heartbeatMs)
      emit({ type: 'connection', open: true })
    }
    socket.onmessage = onMessage
    socket.onclose = () => {
      open = false
      clearInterval(heartbeat)
      for (const id of watches.keys()) {
        closePeer(id)
        emit({ type: 'stream', sessionId: id, stream: null })
        emit({ type: 'status', sessionId: id, status: 'connecting' })
      }
      emit({ type: 'connection', open: false })
      scheduleReconnect()
    }
    socket.onerror = () => {}
  }

  connect()

  return {
    /** Start (or share) watching one candidate. */
    watch(sessionId) {
      const existing = watches.get(sessionId)
      if (existing) {
        existing.refs += 1
        return
      }
      watches.set(sessionId, {
        refs: 1,
        quality: 'tile',
        pc: null,
        pendingCandidates: [],
        remoteSet: false,
        screenStreamId: null,
      })
      if (open) requestWatch(sessionId)
      else emit({ type: 'status', sessionId, status: 'connecting' })
    },
    /** Stop watching once nothing on the page needs this candidate. */
    unwatch(sessionId) {
      const watch = watches.get(sessionId)
      if (!watch) return
      watch.refs -= 1
      if (watch.refs > 0) return
      closePeer(sessionId)
      clearTimeout(watch.retryTimer)
      clearTimeout(watch.recoverTimer)
      watches.delete(sessionId)
      send({ type: 'unwatch', session_id: sessionId })
      emit({ type: 'stream', sessionId, stream: null })
    },
    /** 'tile' or 'peek' (large view). */
    setQuality(sessionId, level) {
      const watch = watches.get(sessionId)
      if (!watch || watch.quality === level) return
      watch.quality = level
      send({ type: 'quality', session_id: sessionId, level })
    },
    /** Screen peek on/off for one watched candidate (screen-share exams). */
    setScreen(sessionId, on) {
      if (!watches.has(sessionId)) return
      send({ type: 'screen', session_id: sessionId, on })
      if (!on) emit({ type: 'screen', sessionId, stream: null })
    },
    close() {
      stopped = true
      clearTimeout(reconnectTimer)
      clearInterval(heartbeat)
      for (const [id, watch] of watches) {
        clearTimeout(watch.retryTimer)
        clearTimeout(watch.recoverTimer)
        closePeer(id)
      }
      watches.clear()
      try {
        socket?.close()
      } catch {
        // already closed
      }
    },
  }
}

// Student side of the optional live camera wall (Phase L2).
//
// For exams that allow live view, the exam page keeps a small connection
// to the server's live relay. Nothing is sent while live view is OFF. When
// an admin turns it on and opens a candidate, the relay announces that
// viewer; the browser then sends a COPY of the camera track straight to
// that admin's browser (WebRTC). The server only passes the connection
// messages -- it never receives or stores video -- and the AI monitoring
// keeps using the original camera track, untouched.
//
// Quality: "tile" (sidebar/grid, ~320x240, 8 fps, 150 kbps) unless the
// admin opens a large view ("peek": ~640x480, 15 fps, 600 kbps).
//
// Screen peek (screen-share exams, Phase L4): on request, a copy of the
// screen the student is ALREADY sharing for the exam is added to that
// admin's connection, and removed again when they close it. Nothing new is
// asked of the student.

import { API_BASE_URL } from '../api/client'
import { nextReconnectDelay, toWebSocketOrigin } from '../api/studentSessionSocket'
import { LIVE_VIEW } from './constants'

export function buildLiveStudentSocketUrl(baseUrl, sessionId, token) {
  const origin = toWebSocketOrigin(baseUrl).replace(/\/+$/, '')
  return `${origin}/ws/live/student/${sessionId}?token=${encodeURIComponent(token)}`
}

/** Sender encoding for a quality level, given the camera's height. Pure. */
export function encodingFor(level, sourceHeight, cfg = LIVE_VIEW) {
  const target = cfg.quality[level] ?? cfg.quality.tile
  const height = sourceHeight > 0 ? sourceHeight : target.height
  return {
    scaleResolutionDownBy: Math.max(1, height / target.height),
    maxBitrate: target.maxBitrate,
    maxFramerate: target.maxFramerate,
  }
}

/** Parses one relay message; null for anything unrecognised. Pure. */
export function parseLiveMessage(raw) {
  let message
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') return null
  return message
}

/**
 * @param {object} options
 * @param {number} options.sessionId
 * @param {string} options.token
 * @param {() => MediaStream|null} options.getCameraStream - the live camera
 * @param {(state: {liveOn: boolean, viewers: number}) => void} [options.onStateChange]
 * @returns {{close(): void}|null}
 */
export function connectLivePublisher({
  sessionId,
  token,
  getCameraStream,
  getScreenStream = () => null,
  onStateChange,
  WebSocketImpl = globalThis.WebSocket,
  PeerConnectionImpl = globalThis.RTCPeerConnection,
  iceServers = LIVE_VIEW.iceServers,
} = {}) {
  if (!sessionId || !token || !WebSocketImpl || !PeerConnectionImpl) return null

  let socket = null
  let stopped = false
  let attempt = 0
  let reconnectTimer = null
  let liveOn = false
  let heartbeat = null
  // viewer id -> { pc, track, sender, pendingCandidates, remoteSet }
  const peers = new Map()

  const report = () => onStateChange?.({ liveOn, viewers: peers.size })
  const send = (message) => {
    if (socket && socket.readyState === WebSocketImpl.OPEN) socket.send(JSON.stringify(message))
  }

  function closePeer(viewer) {
    const peer = peers.get(viewer)
    if (!peer) return
    peers.delete(viewer)
    try {
      peer.pc.close()
    } catch {
      // already closed
    }
    peer.track?.stop()
    peer.screen?.track.stop()
    report()
  }

  function closeAllPeers() {
    for (const viewer of [...peers.keys()]) closePeer(viewer)
  }

  async function applyQuality(viewer, level) {
    const peer = peers.get(viewer)
    if (!peer?.sender?.getParameters) return
    const params = peer.sender.getParameters()
    if (!params.encodings || !params.encodings.length) params.encodings = [{}]
    Object.assign(params.encodings[0], encodingFor(level, peer.track?.getSettings?.().height ?? 0))
    try {
      await peer.sender.setParameters(params)
    } catch {
      // Some browsers reject parameter changes; the stream still works.
    }
  }

  async function sendOffer(viewer, extra = {}) {
    const peer = peers.get(viewer)
    if (!peer) return
    const offer = await peer.pc.createOffer()
    await peer.pc.setLocalDescription(offer)
    send({ type: 'signal', to: viewer, data: { description: peer.pc.localDescription, ...extra } })
  }

  async function startScreen(viewer) {
    const peer = peers.get(viewer)
    if (!peer || peer.screen) return
    const source = getScreenStream?.()?.getVideoTracks?.()[0]
    if (!source || source.readyState === 'ended') {
      send({ type: 'signal', to: viewer, data: { screen: 'unavailable' } })
      return
    }
    const track = source.clone()
    const stream = new MediaStream([track])
    const sender = peer.pc.addTrack(track, stream)
    peer.screen = { track, sender, streamId: stream.id }
    try {
      await sendOffer(viewer, { renegotiate: true, screenStreamId: stream.id })
      const params = sender.getParameters?.()
      if (params) {
        if (!params.encodings || !params.encodings.length) params.encodings = [{}]
        Object.assign(params.encodings[0], encodingFor('screen', track.getSettings?.().height ?? 0))
        await sender.setParameters(params).catch(() => {})
      }
    } catch {
      stopScreen(viewer)
    }
  }

  async function stopScreen(viewer) {
    const peer = peers.get(viewer)
    if (!peer?.screen) return
    const { track, sender } = peer.screen
    peer.screen = null
    try {
      peer.pc.removeTrack(sender)
      track.stop()
      await sendOffer(viewer, { renegotiate: true })
    } catch {
      // The camera stream carries on regardless.
    }
  }

  async function startPeer(viewer) {
    if (!liveOn || peers.has(viewer)) return
    const source = getCameraStream?.()?.getVideoTracks?.()[0]
    if (!source || source.readyState === 'ended') return
    const track = source.clone()
    const pc = new PeerConnectionImpl({ iceServers })
    const peer = { pc, track, sender: null, screen: null, pendingCandidates: [], remoteSet: false }
    peers.set(viewer, peer)
    report()

    pc.onicecandidate = (event) => {
      if (event.candidate) send({ type: 'signal', to: viewer, data: { candidate: event.candidate } })
    }
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closePeer(viewer)
    }
    peer.sender = pc.addTrack(track, new MediaStream([track]))

    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      send({ type: 'signal', to: viewer, data: { description: pc.localDescription } })
      await applyQuality(viewer, 'tile')
    } catch {
      closePeer(viewer)
    }
  }

  async function handleSignal(viewer, data) {
    const peer = peers.get(viewer)
    if (!peer || !data || typeof data !== 'object') return
    try {
      if (data.description) {
        await peer.pc.setRemoteDescription(data.description)
        peer.remoteSet = true
        for (const candidate of peer.pendingCandidates.splice(0)) await peer.pc.addIceCandidate(candidate)
      } else if (data.candidate) {
        if (peer.remoteSet) await peer.pc.addIceCandidate(data.candidate)
        else peer.pendingCandidates.push(data.candidate)
      }
    } catch {
      // A bad message from a viewer only affects that viewer's stream.
    }
  }

  function onMessage(event) {
    const message = parseLiveMessage(event.data)
    if (!message) return
    switch (message.type) {
      case 'live_state':
        liveOn = Boolean(message.on)
        if (!liveOn) closeAllPeers()
        report()
        break
      case 'viewer_join':
        startPeer(message.viewer)
        break
      case 'viewer_leave':
        closePeer(message.viewer)
        break
      case 'signal':
        handleSignal(message.from, message.data)
        break
      case 'quality':
        applyQuality(message.from, message.level)
        break
      case 'screen':
        if (message.on) startScreen(message.from)
        else stopScreen(message.from)
        break
      default:
        break
    }
  }

  function scheduleReconnect() {
    if (stopped) return
    reconnectTimer = setTimeout(open, nextReconnectDelay(attempt))
    attempt += 1
  }

  function open() {
    if (stopped) return
    try {
      socket = new WebSocketImpl(buildLiveStudentSocketUrl(API_BASE_URL, sessionId, token))
    } catch {
      scheduleReconnect()
      return
    }
    socket.onopen = () => {
      attempt = 0
      clearInterval(heartbeat)
      heartbeat = setInterval(() => send({ type: 'ping' }), LIVE_VIEW.heartbeatMs)
    }
    socket.onmessage = onMessage
    socket.onclose = (event) => {
      clearInterval(heartbeat)
      // Streams cannot continue without the relay; viewers reconnect.
      closeAllPeers()
      liveOn = false
      report()
      // 1008: the server refused (exam does not allow live view, session
      // over). Retrying would only be refused again.
      if (event?.code === 1008) return
      scheduleReconnect()
    }
    socket.onerror = () => {}
  }

  open()

  return {
    close() {
      stopped = true
      clearTimeout(reconnectTimer)
      clearInterval(heartbeat)
      closeAllPeers()
      liveOn = false
      report()
      try {
        socket?.close()
      } catch {
        // already closed
      }
    },
  }
}

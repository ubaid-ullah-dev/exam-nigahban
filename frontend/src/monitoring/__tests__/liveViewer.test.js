import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLiveAdminSocketUrl, connectLiveViewer } from '../liveViewer'

class FakeSocket {
  static OPEN = 1
  static instances = []
  constructor(url) {
    this.url = url
    this.readyState = FakeSocket.OPEN
    this.sent = []
    FakeSocket.instances.push(this)
  }
  send(data) {
    this.sent.push(JSON.parse(data))
  }
  close() {}
  open() {
    this.onopen?.()
  }
  receive(message) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

class FakePeer {
  static instances = []
  constructor() {
    this.closed = false
    this.candidates = []
    FakePeer.instances.push(this)
  }
  async setRemoteDescription(d) {
    this.remote = d
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'a' }
  }
  async setLocalDescription(d) {
    this.localDescription = d
  }
  async addIceCandidate(c) {
    this.candidates.push(c)
  }
  close() {
    this.closed = true
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function connect() {
  const events = []
  const viewer = connectLiveViewer({
    token: 't',
    onEvent: (e) => events.push(e),
    WebSocketImpl: FakeSocket,
    PeerConnectionImpl: FakePeer,
    iceServers: [],
  })
  const socket = FakeSocket.instances.at(-1)
  socket.open()
  return { viewer, socket, events }
}

beforeEach(() => {
  FakeSocket.instances = []
  FakePeer.instances = []
})

describe('live viewer (admin)', () => {
  it('builds the admin socket URL', () => {
    expect(buildLiveAdminSocketUrl('http://localhost:8000', 'x')).toBe('ws://localhost:8000/ws/live/admin?token=x')
  })

  it('asks the relay to watch a candidate and answers their offer', async () => {
    const { viewer, socket } = connect()
    viewer.watch(5)
    expect(socket.sent[0]).toEqual({ type: 'watch', session_id: 5 })
    socket.receive({ type: 'signal', session_id: 5, data: { description: { type: 'offer', sdp: 'o' } } })
    await flush()
    expect(FakePeer.instances[0].remote).toEqual({ type: 'offer', sdp: 'o' })
    expect(socket.sent.at(-1)).toEqual({
      type: 'signal',
      session_id: 5,
      data: { description: { type: 'answer', sdp: 'a' } },
    })
  })

  it('shares one stream between several parts of the page', () => {
    const { viewer, socket } = connect()
    viewer.watch(5)
    viewer.watch(5)
    expect(socket.sent.filter((m) => m.type === 'watch')).toHaveLength(1)
    viewer.unwatch(5)
    expect(socket.sent.some((m) => m.type === 'unwatch')).toBe(false)
    viewer.unwatch(5)
    expect(socket.sent.at(-1)).toEqual({ type: 'unwatch', session_id: 5 })
  })

  it('requests the sharper quality for a large view', () => {
    const { viewer, socket } = connect()
    viewer.watch(5)
    viewer.setQuality(5, 'peek')
    expect(socket.sent.at(-1)).toEqual({ type: 'quality', session_id: 5, level: 'peek' })
  })

  it('reports why a stream is unavailable and drops it', async () => {
    const { viewer, socket, events } = connect()
    viewer.watch(5)
    socket.receive({ type: 'signal', session_id: 5, data: { description: { type: 'offer' } } })
    await flush()
    socket.receive({ type: 'watch_ended', session_id: 5, reason: 'live_view_off' })
    expect(FakePeer.instances[0].closed).toBe(true)
    expect(events.at(-1)).toEqual({ type: 'status', sessionId: 5, status: 'unavailable', reason: 'live_view_off' })
  })

  it('watches a candidate again when they come back online', () => {
    const { viewer, socket } = connect()
    viewer.watch(5)
    socket.receive({ type: 'presence', session_id: 5, exam_id: 1, online: true })
    expect(socket.sent.filter((m) => m.type === 'watch')).toHaveLength(2)
  })

  it('passes live-stopped and presence on to the page', () => {
    const { socket, events } = connect()
    socket.receive({ type: 'live_stopped', exam_id: 3 })
    socket.receive({ type: 'presence', session_id: 9, exam_id: 3, online: false })
    expect(events).toContainEqual({ type: 'live_stopped', examId: 3 })
    expect(events).toContainEqual({ type: 'presence', sessionId: 9, examId: 3, online: false })
  })
})

describe('live viewer: screen peek', () => {
  it('asks for the screen and drops it when closed', () => {
    const { viewer, socket, events } = connect()
    viewer.watch(5)
    viewer.setScreen(5, true)
    expect(socket.sent.at(-1)).toEqual({ type: 'screen', session_id: 5, on: true })
    viewer.setScreen(5, false)
    expect(socket.sent.at(-1)).toEqual({ type: 'screen', session_id: 5, on: false })
    expect(events.at(-1)).toEqual({ type: 'screen', sessionId: 5, stream: null })
  })

  it('keeps the connection on a renegotiation and routes the screen track', async () => {
    const { viewer, socket, events } = connect()
    viewer.watch(5)
    socket.receive({ type: 'signal', session_id: 5, data: { description: { type: 'offer' } } })
    await flush()
    const first = FakePeer.instances[0]
    socket.receive({
      type: 'signal',
      session_id: 5,
      data: { description: { type: 'offer', sdp: 'r' }, renegotiate: true, screenStreamId: 'scr-1' },
    })
    await flush()
    expect(FakePeer.instances).toHaveLength(1)
    expect(first.remote).toEqual({ type: 'offer', sdp: 'r' })
    first.ontrack({ streams: [{ id: 'scr-1' }], track: {} })
    expect(events.at(-1)).toEqual({ type: 'screen', sessionId: 5, stream: { id: 'scr-1' } })
    first.ontrack({ streams: [{ id: 'cam-1' }], track: {} })
    expect(events).toContainEqual({ type: 'stream', sessionId: 5, stream: { id: 'cam-1' } })
  })

  it('reports when the candidate has no screen to show', () => {
    const { viewer, socket, events } = connect()
    viewer.watch(5)
    socket.receive({ type: 'signal', session_id: 5, data: { screen: 'unavailable' } })
    return flush().then(() => {
      expect(events.at(-1)).toEqual({ type: 'screen', sessionId: 5, stream: null, unavailable: true })
    })
  })
})

describe('live viewer: recovery', () => {
  afterEach(() => vi.useRealTimers())

  it('restarts a stream whose connection failed', async () => {
    const { viewer, socket, events } = connect()
    viewer.watch(5)
    socket.receive({ type: 'signal', session_id: 5, data: { description: { type: 'offer' } } })
    await flush()
    vi.useFakeTimers()
    const peer = FakePeer.instances[0]
    peer.connectionState = 'failed'
    peer.onconnectionstatechange()
    expect(peer.closed).toBe(true)
    expect(socket.sent.at(-1)).toEqual({ type: 'unwatch', session_id: 5 })
    expect(events).toContainEqual({ type: 'status', sessionId: 5, status: 'connecting' })
    vi.advanceTimersByTime(3000)
    expect(socket.sent.at(-1)).toEqual({ type: 'watch', session_id: 5 })
  })

  it('waits for a brief disconnection to heal before restarting', async () => {
    const { viewer, socket } = connect()
    viewer.watch(5)
    socket.receive({ type: 'signal', session_id: 5, data: { description: { type: 'offer' } } })
    await flush()
    vi.useFakeTimers()
    const peer = FakePeer.instances[0]
    peer.connectionState = 'disconnected'
    peer.onconnectionstatechange()
    vi.advanceTimersByTime(4000)
    peer.connectionState = 'connected'
    peer.onconnectionstatechange()
    vi.advanceTimersByTime(10000)
    expect(peer.closed).toBe(false)
    expect(socket.sent.some((m) => m.type === 'unwatch')).toBe(false)
  })

  it('sends a keep-alive while connected', () => {
    vi.useFakeTimers()
    const { socket } = connect()
    vi.advanceTimersByTime(25000)
    expect(socket.sent.at(-1)).toEqual({ type: 'ping' })
  })
})


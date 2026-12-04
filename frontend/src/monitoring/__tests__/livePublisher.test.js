import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLiveStudentSocketUrl, connectLivePublisher, encodingFor, parseLiveMessage } from '../livePublisher'

// --- fakes ------------------------------------------------------------------
class FakeSocket {
  static OPEN = 1
  static CONNECTING = 0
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
  close() {
    this.readyState = 3
  }
  receive(message) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

class FakePeer {
  static instances = []
  constructor(config) {
    this.config = config
    this.closed = false
    this.remote = null
    this.candidates = []
    this.params = { encodings: [{}] }
    FakePeer.instances.push(this)
  }
  removeTrack(sender) {
    this.removed = sender
  }
  addTrack(track) {
    if (this.track) this.screenTrack = track
    else this.track = track
    return {
      getParameters: () => this.params,
      setParameters: async (p) => {
        this.params = p
      },
    }
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0' }
  }
  async setLocalDescription(d) {
    this.localDescription = d
  }
  async setRemoteDescription(d) {
    this.remote = d
  }
  async addIceCandidate(c) {
    this.candidates.push(c)
  }
  close() {
    this.closed = true
  }
}

function fakeCameraStream() {
  const track = {
    readyState: 'live',
    clone() {
      return { stopped: false, stop() { this.stopped = true }, getSettings: () => ({ height: 720 }) }
    },
  }
  return { getVideoTracks: () => [track] }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

function fakeScreenStream() {
  const track = {
    readyState: 'live',
    clone() {
      return { stopped: false, stop() { this.stopped = true }, getSettings: () => ({ height: 1080 }) }
    },
  }
  return { getVideoTracks: () => [track] }
}

function connect(overrides = {}) {
  const states = []
  const publisher = connectLivePublisher({
    sessionId: 7,
    token: 'tok',
    getCameraStream: fakeCameraStream,
    onStateChange: (s) => states.push(s),
    WebSocketImpl: FakeSocket,
    PeerConnectionImpl: FakePeer,
    iceServers: [],
    ...overrides,
  })
  return { publisher, socket: FakeSocket.instances.at(-1), states }
}

beforeEach(() => {
  FakeSocket.instances = []
  FakePeer.instances = []
  globalThis.MediaStream = class {
    constructor(tracks) {
      this.tracks = tracks
      this.id = `ms-${Math.random().toString(36).slice(2)}`
    }
  }
})

afterEach(() => {
  delete globalThis.MediaStream
  vi.useRealTimers()
})

// --- pure helpers -------------------------------------------------------------
describe('live publisher helpers', () => {
  it('builds the secure socket URL from the API address', () => {
    expect(buildLiveStudentSocketUrl('https://api.example.com/', 5, 'a b')).toBe(
      'wss://api.example.com/ws/live/student/5?token=a%20b',
    )
  })

  it('sizes tiles small and the large view sharper', () => {
    expect(encodingFor('tile', 720)).toEqual({ scaleResolutionDownBy: 3, maxBitrate: 150000, maxFramerate: 8 })
    expect(encodingFor('peek', 720)).toEqual({ scaleResolutionDownBy: 1.5, maxBitrate: 600000, maxFramerate: 15 })
    // Never scales up a small camera.
    expect(encodingFor('peek', 240).scaleResolutionDownBy).toBe(1)
  })

  it('ignores malformed relay messages', () => {
    expect(parseLiveMessage('not json')).toBeNull()
    expect(parseLiveMessage('[]')).toBeNull()
    expect(parseLiveMessage('{"type":"live_state","on":true}')).toEqual({ type: 'live_state', on: true })
  })
})

// --- behaviour ----------------------------------------------------------------
describe('live publisher', () => {
  it('streams nothing while live view is off', async () => {
    const { socket } = connect()
    socket.receive({ type: 'live_state', on: false })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    expect(FakePeer.instances).toHaveLength(0)
  })

  it('sends a copy of the camera to a viewer once live view is on', async () => {
    const { socket, states } = connect()
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    expect(FakePeer.instances).toHaveLength(1)
    expect(socket.sent[0]).toEqual({ type: 'signal', to: 'v1', data: { description: { type: 'offer', sdp: 'v=0' } } })
    // Starts at tile quality.
    expect(FakePeer.instances[0].params.encodings[0].maxBitrate).toBe(150000)
    expect(states.at(-1)).toEqual({ liveOn: true, viewers: 1 })
  })

  it('applies the answer and network candidates in order', async () => {
    const { socket } = connect()
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    socket.receive({ type: 'signal', from: 'v1', data: { candidate: { c: 1 } } })
    await flush()
    expect(FakePeer.instances[0].candidates).toEqual([])
    socket.receive({ type: 'signal', from: 'v1', data: { description: { type: 'answer' } } })
    await flush()
    expect(FakePeer.instances[0].remote).toEqual({ type: 'answer' })
    expect(FakePeer.instances[0].candidates).toEqual([{ c: 1 }])
  })

  it('switches to the large-view quality on request', async () => {
    const { socket } = connect()
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    socket.receive({ type: 'quality', from: 'v1', level: 'peek' })
    await flush()
    expect(FakePeer.instances[0].params.encodings[0].maxBitrate).toBe(600000)
  })

  it('stops every stream the moment live view is turned off', async () => {
    const { socket, states } = connect()
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    socket.receive({ type: 'viewer_join', viewer: 'v2' })
    await flush()
    socket.receive({ type: 'live_state', on: false })
    expect(FakePeer.instances.every((p) => p.closed)).toBe(true)
    expect(FakePeer.instances.every((p) => p.track.stopped)).toBe(true)
    expect(states.at(-1)).toEqual({ liveOn: false, viewers: 0 })
  })

  it('ends one viewer without affecting the others', async () => {
    const { socket, states } = connect()
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    socket.receive({ type: 'viewer_join', viewer: 'v2' })
    await flush()
    socket.receive({ type: 'viewer_leave', viewer: 'v1' })
    expect(FakePeer.instances[0].closed).toBe(true)
    expect(FakePeer.instances[1].closed).toBe(false)
    expect(states.at(-1).viewers).toBe(1)
  })

  it('does not retry when the server refuses the connection', () => {
    vi.useFakeTimers()
    const { socket } = connect()
    socket.onclose({ code: 1008 })
    vi.advanceTimersByTime(60000)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('reconnects after a network drop', () => {
    vi.useFakeTimers()
    const { socket } = connect()
    socket.onclose({ code: 1006 })
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.instances).toHaveLength(2)
  })

  it('close() stops everything and never reconnects', async () => {
    vi.useFakeTimers()
    const { publisher, socket } = connect()
    socket.receive({ type: 'live_state', on: true })
    publisher.close()
    socket.onclose?.({ code: 1000 })
    vi.advanceTimersByTime(60000)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('needs a session and a token', () => {
    expect(connectLivePublisher({ sessionId: null, token: 'x', WebSocketImpl: FakeSocket, PeerConnectionImpl: FakePeer })).toBeNull()
    expect(connectLivePublisher({ sessionId: 1, token: null, WebSocketImpl: FakeSocket, PeerConnectionImpl: FakePeer })).toBeNull()
  })
})

describe('live publisher: screen peek', () => {
  it('adds a copy of the shared screen on request and renegotiates', async () => {
    const { socket } = connect({ getScreenStream: fakeScreenStream })
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    socket.receive({ type: 'screen', from: 'v1', on: true })
    await flush()
    const peer = FakePeer.instances[0]
    expect(peer.screenTrack).toBeTruthy()
    const offer = socket.sent.at(-1)
    expect(offer.data.renegotiate).toBe(true)
    expect(offer.data.screenStreamId).toMatch(/^ms-/)
  })

  it('removes the screen copy when the admin closes it', async () => {
    const { socket } = connect({ getScreenStream: fakeScreenStream })
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    socket.receive({ type: 'screen', from: 'v1', on: true })
    await flush()
    socket.receive({ type: 'screen', from: 'v1', on: false })
    await flush()
    const peer = FakePeer.instances[0]
    expect(peer.removed).toBeTruthy()
    expect(peer.screenTrack.stopped).toBe(true)
    expect(socket.sent.at(-1).data).toEqual({ description: { type: 'offer', sdp: 'v=0' }, renegotiate: true })
  })

  it('tells the admin when no screen is being shared, never asking the student', async () => {
    const { socket } = connect()
    socket.receive({ type: 'live_state', on: true })
    socket.receive({ type: 'viewer_join', viewer: 'v1' })
    await flush()
    socket.receive({ type: 'screen', from: 'v1', on: true })
    await flush()
    expect(socket.sent.at(-1)).toEqual({ type: 'signal', to: 'v1', data: { screen: 'unavailable' } })
  })
})


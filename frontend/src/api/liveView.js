import apiClient from './client'

// Optional live camera wall (backend/app/api/routes/live_view.py).

// Connection helpers (STUN/TURN) configured on the server; TURN
// credentials are per user and time-limited.
export async function getLiveIceServers() {
  const { data } = await apiClient.get('/api/live/ice-servers')
  return data.ice_servers
}

export async function listLiveExams() {
  const { data } = await apiClient.get('/api/live/exams')
  return data
}

export async function startLiveView(examId) {
  const { data } = await apiClient.post(`/api/live/exams/${examId}/start`)
  return data
}

export async function stopLiveView(examId) {
  const { data } = await apiClient.post(`/api/live/exams/${examId}/stop`)
  return data
}

export async function listLiveCandidates(examId) {
  const { data } = await apiClient.get(`/api/live/exams/${examId}/candidates`)
  return data
}

// Recorded in the audit history each time an admin opens a large view.
export async function recordLivePeek(sessionId, target = 'camera') {
  await apiClient.post(`/api/live/sessions/${sessionId}/peek`, null, { params: { target } })
}

export async function listLiveViewAudit(limit = 20) {
  const { data } = await apiClient.get('/api/live/audit', { params: { limit } })
  return data
}

// Live check: one candidate, from a violation review. Renew by calling
// start again; the server ends it by itself after two minutes otherwise.
export async function startLiveCheck(sessionId) {
  const { data } = await apiClient.post(`/api/live/sessions/${sessionId}/check`)
  return data
}

export async function endLiveCheck(sessionId) {
  await apiClient.delete(`/api/live/sessions/${sessionId}/check`)
}

export async function getLiveSessionSummary(sessionId) {
  const { data } = await apiClient.get(`/api/live/sessions/${sessionId}/summary`)
  return data
}

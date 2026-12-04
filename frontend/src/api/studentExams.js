import apiClient from './client'

export async function listAvailableExams() {
  const { data } = await apiClient.get('/api/student/exams')
  return data
}

export async function getAvailableExam(examId) {
  const { data } = await apiClient.get(`/api/student/exams/${examId}`)
  return data
}

export async function startExam(examId) {
  const { data } = await apiClient.post(`/api/student/exams/${examId}/start`)
  return data
}

export async function getSession(sessionId) {
  const { data } = await apiClient.get(`/api/student/sessions/${sessionId}`)
  return data
}

export async function getSessionQuestions(sessionId) {
  const { data } = await apiClient.get(`/api/student/sessions/${sessionId}/questions`)
  return data
}

export async function getSessionAnswers(sessionId) {
  const { data } = await apiClient.get(`/api/student/sessions/${sessionId}/answers`)
  return data
}

export async function saveAnswer(sessionId, questionId, selectedAnswer) {
  const { data } = await apiClient.put(
    `/api/student/sessions/${sessionId}/answers/${questionId}`,
    { selected_answer: selectedAnswer },
  )
  return data
}

export async function submitExam(sessionId) {
  const { data } = await apiClient.post(`/api/student/sessions/${sessionId}/submit`)
  return data
}

export async function getIspringLaunch(sessionId) {
  const { data } = await apiClient.get(`/api/student/sessions/${sessionId}/ispring-launch`)
  return data
}

export async function commitScormState(sessionId, values) {
  const { data } = await apiClient.put(`/api/student/sessions/${sessionId}/scorm-state`, {
    values,
  })
  return data
}

export async function finishScormAttempt(sessionId, values) {
  const { data } = await apiClient.post(`/api/student/sessions/${sessionId}/scorm-finish`, {
    values,
  })
  return data
}

// Face identity check before starting an exam that requires it.
// 1. getIdentityChallenge: the server's signed request for two head turns
//    in random order ({ token, steps, expires_in }).
// 2. checkIdentity: straight-on frames plus one frame per requested turn,
//    each { step: 'center' | 'left' | 'right', image: base64 JPEG }.
// Returns { result, message, verified_until }; the score is never sent.
export async function getIdentityChallenge(examId) {
  const { data } = await apiClient.get(`/api/student/exams/${examId}/identity-challenge`)
  return data
}

export async function checkIdentity(examId, { challenge, consent, frames }) {
  const { data } = await apiClient.post(`/api/student/exams/${examId}/identity-check`, {
    challenge,
    consent,
    frames,
  })
  return data
}

// Silent identity re-check during an exam (Exam.require_identity_check).
// The server only answers "received"; a mismatch becomes a violation for
// the invigilator.
export async function sendIdentityRecheck(sessionId, frames, trigger = 'periodic') {
  const { data } = await apiClient.post(`/api/student/sessions/${sessionId}/identity-recheck`, {
    frames,
    trigger,
  })
  return data
}

// In-person approval: while the identity check is not passed, the System
// check page asks whether the invigilator wants a live photo (and whether
// they have approved). A requested photo is sent once and kept in memory
// on the server for a few minutes only.
export async function getLivePhotoRequest(examId) {
  const { data } = await apiClient.get(`/api/student/exams/${examId}/live-photo-request`)
  return data
}

export async function sendLivePhoto(examId, imageBase64) {
  await apiClient.post(`/api/student/exams/${examId}/live-photo`, { image_base64: imageBase64 })
}

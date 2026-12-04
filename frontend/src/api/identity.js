import apiClient from './client'

// Face identity checks, for administrators: failed checks to look at, and
// in-person approval when a student's identity is confirmed another way
// (for example by their ID card).
export async function listIdentityChecks({ result, page = 1, pageSize = 20 } = {}) {
  const { data } = await apiClient.get('/api/admin/identity-checks', {
    params: { result: result || undefined, page, page_size: pageSize },
  })
  return data
}

export async function approveIdentity({ studentId, examId, reason }) {
  const { data } = await apiClient.post('/api/admin/identity-checks/approve', {
    student_id: studentId,
    exam_id: examId,
    reason: reason || undefined,
  })
  return data
}

// Live photo for in-person approval: the invigilator asks the student's
// System check page for a fresh camera photo and compares it with the
// photo on record. Approval is refused until one has arrived. The server
// keeps it in memory for a few minutes only.
export async function requestLivePhoto({ studentId, examId }) {
  await apiClient.post('/api/admin/identity-checks/live-photo-request', {
    student_id: studentId,
    exam_id: examId,
  })
}

// { ready, image_base64, captured_at, score }
export async function getLivePhoto({ studentId, examId }) {
  const { data } = await apiClient.get('/api/admin/identity-checks/live-photo', {
    params: { student_id: studentId, exam_id: examId },
  })
  return data
}

export async function discardLivePhoto({ studentId, examId }) {
  await apiClient.delete('/api/admin/identity-checks/live-photo', {
    params: { student_id: studentId, exam_id: examId },
  })
}

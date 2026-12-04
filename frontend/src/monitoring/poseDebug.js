// Live head-angle readout used to calibrate the head-pose thresholds on real
// exam hardware. Off by default and never shown to students in a normal
// exam: it needs BOTH
//   1. a development build, or a build made with VITE_POSE_DEBUG=true, and
//   2. ?poseDebug=1 in the address bar.
// It only appears on the System check page, where no exam session is
// running, so calibrating never records a violation.

export function isPoseDebugEnabled(search = typeof window === 'undefined' ? '' : window.location.search) {
  const buildAllows = import.meta.env.DEV || import.meta.env.VITE_POSE_DEBUG === 'true'
  if (!buildAllows) return false
  return new URLSearchParams(search).get('poseDebug') === '1'
}

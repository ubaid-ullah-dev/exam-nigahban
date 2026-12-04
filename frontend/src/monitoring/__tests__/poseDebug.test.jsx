import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import PoseDebugPanel from '../PoseDebugPanel'
import { isPoseDebugEnabled } from '../poseDebug'

describe('isPoseDebugEnabled', () => {
  it('needs ?poseDebug=1 in the address', () => {
    expect(isPoseDebugEnabled('')).toBe(false)
    expect(isPoseDebugEnabled('?poseDebug=0')).toBe(false)
    expect(isPoseDebugEnabled('?poseDebug=1')).toBe(true)
  })
})

describe('PoseDebugPanel', () => {
  it('shows the live angles, the label and the learned straight-ahead', () => {
    const raw = renderToStaticMarkup(
      <PoseDebugPanel
        status="running"
        pose={{
          label: 'HEAD_DOWN',
          yawDeg: -3.2,
          pitchDeg: -14.6,
          calibrated: true,
          baseline: { yawDeg: 1.5, pitchDeg: -6 },
        }}
      />,
    )
    const html = raw.replace(/<!-- -->/g, '')
    expect(html).toContain('Head down')
    expect(html).toContain('14.6° down')
    expect(html).toContain('3.2° left')
    expect(html).toContain('Straight ahead learned')
  })

  it('asks for a face while none is in view', () => {
    const html = renderToStaticMarkup(<PoseDebugPanel status="running" pose={null} />)
    expect(html).toContain('Waiting for one face')
  })
})

import { describe, expect, it } from 'vitest'

import { demoFailures } from '../demo-summary'

const step = { files: {}, headRevision: 1, ms: 1 }

describe('demoFailures', () => {
  it('fails a rejected move and its skipped undo', () => {
    expect(demoFailures([
      { ...step, name: 'upload-and-select', status: 'succeeded' },
      { ...step, errorCode: 'move_clips', name: 'move-left', status: 'failed' },
      { ...step, name: 'undo-move-left', status: 'skipped' },
    ])).toEqual(['move-left: failed', 'undo-move-left: skipped'])
  })

  it('fails a false check on a succeeded step', () => {
    expect(demoFailures([{ ...step, checks: { restoresOriginalAsset: false }, name: 'undo-remove', status: 'succeeded' }])).toEqual(['undo-remove: restoresOriginalAsset'])
  })
})

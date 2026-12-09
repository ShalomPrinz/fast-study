import { describe, it, expect } from 'vitest'
import { manualDraft } from './ManualDownloadsContext'
import { prefillAddFiles } from './prefillAddFiles'

describe('prefilling the file form from a lecture', () => {
  it('selects the file source and fills the target', () => {
    prefillAddFiles('Algo', 'Recitation 2', 'recitation')
    expect(manualDraft()).toMatchObject({
      source: 'file',
      course: 'Algo',
      kind: 'recitation',
      name: 'Recitation 2',
    })
  })
})

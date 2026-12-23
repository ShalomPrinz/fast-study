import { describe, expect, it } from 'vitest'
import { PHONE_UPLOAD_CODES } from '@/services/gateway'
import { GENERIC_UPLOAD_FAILURE, UPLOAD_FAILURES, uploadFailure, uploadShare } from './statusRows'

describe('uploadShare', () => {
  it('is the share sent, capped at 1 when the size was stale', () => {
    expect(uploadShare({ sent: 25, total: 100 })).toBe(0.25)
    expect(uploadShare({ sent: 150, total: 100 })).toBe(1)
  })

  it('is null when the size is unknown', () => {
    expect(uploadShare({ sent: 10, total: null })).toBeNull()
    expect(uploadShare({ sent: 0, total: 0 })).toBeNull()
  })
})

describe('uploadFailure', () => {
  it('has its own sentence for a known code, the generic one otherwise', () => {
    expect(uploadFailure('file_locked')).toBe(UPLOAD_FAILURES.file_locked)
    expect(uploadFailure('something_new')).toBe(GENERIC_UPLOAD_FAILURE)
    expect(uploadFailure(null)).toBe(GENERIC_UPLOAD_FAILURE)
    expect(uploadFailure('constructor')).toBe(GENERIC_UPLOAD_FAILURE)
  })

  it("has a sentence for each of the phone's own upload codes", () => {
    for (const code of PHONE_UPLOAD_CODES) {
      expect(uploadFailure(code)).not.toBe(GENERIC_UPLOAD_FAILURE)
    }
  })
})

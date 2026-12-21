import { describe, expect, it } from 'vitest'
import type { Course, Lecture } from '@/types'
import { GatewayError } from '@/services/gateway'
import type { PhoneFile } from '@/services/native'
import { planUpload } from '@/services/upload'
import {
  BAD_NAME,
  blockedBy,
  DOWNLOAD_FAILURES,
  downloadFailure,
  existingTarget,
  GENERIC_DOWNLOAD_FAILURE,
  kindFor,
} from './shareForm'

const lecture = (name: string) => ({ name }) as Lecture
function course(lectures: string[], recitations: string[] = [], lectures_only = false): Course {
  return {
    name: 'C',
    lectures: lectures.map(lecture),
    recitations: recitations.map(lecture),
    lectures_only,
  } as unknown as Course
}
const file = (name: string): PhoneFile => ({ id: name, name, size: null, type: null })

describe('downloadFailure', () => {
  it('has its own sentence for a known code, the generic one otherwise', () => {
    expect(downloadFailure(new GatewayError('x', 'link_dead'))).toBe(DOWNLOAD_FAILURES.link_dead)
    expect(downloadFailure(new GatewayError('x', 'something_new'))).toBe(GENERIC_DOWNLOAD_FAILURE)
    expect(downloadFailure(new GatewayError('x', 'constructor'))).toBe(GENERIC_DOWNLOAD_FAILURE)
    expect(downloadFailure(new TypeError('boom'))).toBe(GENERIC_DOWNLOAD_FAILURE)
  })

  it('asks for another name only when the refused field is the lecture', () => {
    const refused = (field: string) => new GatewayError('x', 'invalid_request', { field })
    expect(downloadFailure(refused('lecture'))).toBe(BAD_NAME)
    expect(downloadFailure(refused('url'))).toBe(GENERIC_DOWNLOAD_FAILURE)
  })
})

describe('kindFor', () => {
  it('keeps the picked kind, except in a lectures-only course', () => {
    expect(kindFor(course([]), 'recitation', 'X')).toBe('recitation')
    expect(kindFor(course([], [], true), 'recitation', 'X')).toBe('lecture')
    expect(kindFor(undefined, 'recitation', 'X')).toBe('recitation')
  })

  it('keeps an existing recitation of a lectures-only course a recitation, matched like lectureExists, unless a lecture shares its name', () => {
    const c = course(['L1', 'Both'], ['R1', 'Both'], true)
    expect(kindFor(c, 'lecture', ' R1 ')).toBe('recitation')
    expect(kindFor(c, 'lecture', 'r1')).toBe('recitation')
    expect(kindFor(c, 'lecture', 'both')).toBe('lecture')
    expect(kindFor(c, 'lecture', 'Both')).toBe('lecture')
    expect(kindFor(c, 'lecture', 'L1')).toBe('lecture')
  })
})

describe('kindFor exact before case-insensitive', () => {
  it('an exact lecture or recitation wins over a case-insensitive other', () => {
    const c = course(['r1'], ['R1'], true)
    expect(kindFor(c, 'lecture', 'R1')).toBe('recitation')
    expect(kindFor(c, 'recitation', 'r1')).toBe('lecture')
  })
})

describe('blockedBy', () => {
  it('names the first thing missing, busy before course before name', () => {
    expect(blockedBy(true, null, '')).toBe('busy')
    expect(blockedBy(false, null, 'L1')).toBe('course')
    expect(blockedBy(false, 'C', '   ')).toBe('name')
    expect(blockedBy(false, 'C', 'L1')).toBeNull()
  })
})

describe('existingTarget', () => {
  const c = course(['Lecture 1'], ['Recitation 1'])

  it('says a link, a video or an audio file replaces an existing lecture', () => {
    expect(existingTarget('https://y.tu/x', null, c, 'lecture', ' lecture 1 ')).toBe('replace')
    const withVideo = planUpload([file('a.mp4'), file('b.pdf')])
    expect(existingTarget(null, withVideo, c, 'lecture', 'Lecture 1')).toBe('replace')
    const withAudio = planUpload([file('a.mp3')])
    expect(existingTarget(null, withAudio, c, 'lecture', 'Lecture 1')).toBe('replace')
  })

  it('says materials alone are added to an existing lecture', () => {
    expect(existingTarget(null, planUpload([file('b.pdf')]), c, 'lecture', 'Lecture 1')).toBe('add')
  })

  it("finds a lectures-only course's recitation under the recitation kind", () => {
    const c = course(['L1'], ['R1'], true)
    const kind = kindFor(c, 'lecture', 'R1')
    expect(existingTarget('https://y.tu/x', null, c, kind, 'R1')).toBe('replace')
  })

  it('is null for a new name, or the same name under the other kind', () => {
    expect(existingTarget('https://y.tu/x', null, c, 'lecture', 'Lecture 2')).toBeNull()
    expect(existingTarget('https://y.tu/x', null, c, 'recitation', 'Lecture 1')).toBeNull()
  })
})

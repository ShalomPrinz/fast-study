import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SharePicked } from './native'
import { choiceOf, repeatChoice, saveChoice, savedChoice, savePicks } from './studyChoice'

const native = vi.hoisted(() => ({
  calls: [] as object[],
  code: null as string | null,
  pick: null as ((picked: unknown) => void) | null,
}))
vi.mock('./native', () => {
  const call = async (options: object) => {
    if (native.code) throw Object.assign(new Error('no'), { code: native.code })
    native.calls.push(options)
  }
  const addListener = async (_event: string, listener: (picked: unknown) => void) => {
    native.pick = listener
    return { remove: async () => void (native.pick = null) }
  }
  return { Companion: { shareFile: call, copyText: call, addListener } }
})

const claude = 'com.anthropic.claude/com.anthropic.claude.ShareActivity'
const text = () => Promise.resolve('text')

beforeEach(() => {
  native.calls = []
  native.code = null
  const stored = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
})

describe('choiceOf', () => {
  it.each<[string, SharePicked, object]>([
    [
      'an AI app',
      { app: claude, name: 'Claude', target: 'New chat' },
      { kind: 'ai_app', name: 'Claude' },
    ],
    [
      'another app',
      { app: 'com.whatsapp/.Send', name: 'WhatsApp', target: null },
      { kind: 'app', name: 'WhatsApp' },
    ],
    [
      'one entry of several',
      { app: 'com.docs/.Copy', name: 'Drive', target: 'Copy' },
      { kind: 'app', name: 'Drive (Copy)' },
    ],
    ['the copy in the sheet', { copied: true }, { kind: 'copy' }],
  ])('reads %s', (_what, picked, choice) => {
    expect(choiceOf(picked)).toMatchObject(choice)
  })
})

describe('the saved choice', () => {
  it('is the last pick reported, and stays when a sheet reports none', async () => {
    const stop = savePicks()
    expect(savedChoice()).toBeNull()
    native.pick?.({ app: claude, name: 'Claude', target: null })
    expect(savedChoice()).toEqual({ kind: 'ai_app', app: claude, name: 'Claude' })
    stop()
    await vi.waitFor(() => expect(native.pick).toBeNull())
    expect(savedChoice()).not.toBeNull()
  })

  it('reads as none when broken, or a site no longer offered', () => {
    localStorage.setItem('studyChoice', '{')
    expect(savedChoice()).toBeNull()
    saveChoice({ kind: 'site', name: 'Gone' })
    expect(savedChoice()).toBeNull()
  })
})

describe('repeatChoice', () => {
  it('sends the file straight to the app', async () => {
    expect(await repeatChoice({ kind: 'ai_app', app: claude, name: 'Claude' }, text(), 'L1')).toBe(
      'done',
    )
    expect(native.calls).toEqual([
      { data: btoa('text'), name: 'L1.md', type: 'text/plain', app: claude },
    ])
  })

  it('copies, and opens the site for one', async () => {
    await repeatChoice({ kind: 'copy' }, text(), 'L1')
    await repeatChoice({ kind: 'site', name: 'ChatGPT' }, text(), 'L1')
    expect(native.calls).toEqual([
      { text: 'text', url: undefined },
      { text: 'text', url: 'https://chatgpt.com/' },
    ])
  })

  it('forgets an app that is gone, and keeps it through any other failure', async () => {
    const choice = { kind: 'app', app: 'com.whatsapp/.Send', name: 'WhatsApp' } as const
    saveChoice(choice)
    native.code = 'share_failed'
    expect(await repeatChoice(choice, text(), 'L1')).toBe('failed')
    expect(savedChoice()).toEqual(choice)
    native.code = 'no_app'
    expect(await repeatChoice(choice, text(), 'L1')).toBe('no_app')
    expect(savedChoice()).toBeNull()
  })
})

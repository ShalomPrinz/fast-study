// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { resolveServiceError } from '@/shared/i18n/serviceErrors'
import type { PairedPhone } from '@/services/phones'
import RemoteView from './RemoteView'

const qrSvg = vi.hoisted(() =>
  vi.fn<(value: string, options?: object) => Promise<string>>(
    async () => '<svg xmlns="http://www.w3.org/2000/svg"/>',
  ),
)
vi.mock('qrcode', () => ({ toString: qrSvg }))
vi.mock('@/services/toaster', () => ({ toast: vi.fn() }))

i18n.activate('en')

const A: PairedPhone = { id: 'a', name: 'Pixel', pairedAt: 1, lastSeen: 2 }
const B: PairedPhone = { id: 'b', name: 'Galaxy', pairedAt: 3, lastSeen: 4 }
const FIVE_MINUTES = 5 * 60 * 1000

// A bridge whose `subscribe` hands its callback to `push`, so a test plays the gateway's pushes.
function bridge({
  devices = [A],
  pair = vi.fn(async () => ({ qr: 'PAIRING-PAYLOAD', expiresAt: Date.now() + FIVE_MINUTES })),
  secureStorage = true,
}: {
  devices?: PairedPhone[]
  pair?: () => Promise<{ qr: string; expiresAt: number }>
  secureStorage?: boolean
} = {}) {
  let listener: ((devices: PairedPhone[]) => void) | null = null
  const phones = {
    list: vi.fn(async () => devices),
    pair,
    cancelPairing: vi.fn(async () => {}),
    revoke: vi.fn(async () => {}),
    subscribe: vi.fn((cb: (devices: PairedPhone[]) => void) => {
      listener = cb
      return () => {
        listener = null
      }
    }),
    setLanguage: vi.fn(),
  }
  window.faststudy = {
    phones,
    checks: { secureStorage },
    packaged: true,
    version: '1.2.3',
    open: { file: vi.fn(), external: vi.fn(async () => {}) },
  }
  const push = (next: PairedPhone[]) => act(() => listener?.(next))
  return { phones, push }
}

async function mount() {
  const page = createElement(
    Routes,
    null,
    createElement(Route, { path: '/remote', element: createElement(RemoteView) }),
    createElement(Route, { path: '/', element: createElement('p', { id: 'home' }) }),
  )
  const view = render(
    createElement(
      I18nProvider,
      { i18n },
      createElement(MemoryRouter, { initialEntries: ['/remote'] }, page),
    ),
  )
  await act(async () => {}) // the mount's list() answer
  return view
}

async function startPairing() {
  await act(async () => {
    fireEvent.click(document.querySelector('.phones-pair')!)
  })
}

const pairing = () => document.querySelector('.phones-pairing')
const countdown = () => document.querySelector('.phones-countdown')?.textContent ?? ''

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  qrSvg.mockClear()
  delete window.faststudy
})

describe('RemoteView', () => {
  it('goes home without the gateway bridge', async () => {
    await mount()
    expect(document.querySelector('#home')).not.toBeNull()
    expect(document.querySelector('.phones-pair')).toBeNull()
  })

  it('never shows two QR codes: the install one, then only the pairing one, then the install one', async () => {
    bridge()
    await mount()
    const qrs = () => document.querySelectorAll('.phones-qr').length
    expect(qrs()).toBe(1)
    expect(document.querySelector('.phones-install')).not.toBeNull()
    await startPairing()
    expect(qrs()).toBe(1)
    expect(document.querySelector('.phones-install')).toBeNull()
    fireEvent.click(document.querySelector('.phones-pair-cancel')!)
    expect(qrs()).toBe(1)
    expect(document.querySelector('.phones-install')).not.toBeNull()
  })

  it('shows the install QR for this release and opens its link outside the app', async () => {
    bridge()
    await mount()
    const url =
      'https://github.com/ShalomPrinz/fast-study/releases/download/v1.2.3/FastStudy-Companion.apk'
    expect(qrSvg).toHaveBeenCalledWith(url, expect.objectContaining({ type: 'svg' }))
    fireEvent.click(document.querySelector('.phones-install-link')!)
    expect(window.faststudy!.open!.external).toHaveBeenCalledWith(url)
  })

  it('shows the pairing QR verbatim with a live countdown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    bridge()
    await mount()
    await startPairing()
    expect(pairing()).not.toBeNull()
    expect(qrSvg).toHaveBeenCalledWith('PAIRING-PAYLOAD', expect.anything())
    expect(countdown()).toContain('5:00')
    act(() => vi.advanceTimersByTime(1000))
    expect(countdown()).toContain('4:59')
  })

  it('closes when a push brings a new phone, and only then', async () => {
    const { phones, push } = bridge()
    await mount()
    await startPairing()
    push([A])
    expect(pairing()).not.toBeNull()
    push([A, B])
    expect(pairing()).toBeNull()
    // The gateway closed the used pairing itself.
    expect(phones.cancelPairing).not.toHaveBeenCalled()
  })

  it('closes and cancels once the code expires', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const { phones } = bridge({
      pair: vi.fn(async () => ({ qr: 'P', expiresAt: Date.now() + 2000 })),
    })
    await mount()
    await startPairing()
    expect(pairing()).not.toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    expect(pairing()).toBeNull()
    expect(phones.cancelPairing).toHaveBeenCalledOnce()
  })

  it('cancels on Cancel and on unmount', async () => {
    const { phones } = bridge()
    const view = await mount()
    await startPairing()
    fireEvent.click(document.querySelector('.phones-pair-cancel')!)
    expect(pairing()).toBeNull()
    expect(phones.cancelPairing).toHaveBeenCalledOnce()

    await startPairing()
    view.unmount()
    expect(phones.cancelPairing).toHaveBeenCalledTimes(2)
  })

  it('renders a pairing failure as the catalog headline over the reason verbatim', async () => {
    const reason = 'listen EADDRINUSE 0.0.0.0:41234'
    bridge({
      pair: vi.fn(async () => {
        throw Object.assign(new Error(reason), { code: 'gateway_pair_failed' })
      }),
    })
    await mount()
    await startPairing()
    const error = document.querySelector('.phones-pair-error')!
    expect(error.querySelector('.service-error-headline')?.textContent).toBe(
      resolveServiceError({ message: reason, code: 'gateway_pair_failed' }).headline,
    )
    expect(error.querySelector('.service-error-detail')?.textContent).toBe(reason)
    expect(pairing()).toBeNull()
  })

  it('revokes a phone by its id only after the confirm', async () => {
    const { phones } = bridge({ devices: [A, B] })
    await mount()
    const revokeOf = (id: string) =>
      document.querySelector(`.phones-row[data-phone-id="${id}"] .phones-revoke`)!

    fireEvent.click(revokeOf('b'))
    expect(phones.revoke).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('.modal .btn--ghost')!)
    expect(document.querySelector('.modal')).toBeNull()
    expect(phones.revoke).not.toHaveBeenCalled()

    fireEvent.click(revokeOf('b'))
    await act(async () => {
      fireEvent.click(document.querySelector('.modal .btn--danger')!)
    })
    expect(phones.revoke).toHaveBeenCalledExactlyOnceWith('b')
  })

  it('lists the pushed phones, newest first, and an empty state once none is left', async () => {
    const { push } = bridge({ devices: [A] })
    await mount()
    const ids = () =>
      [...document.querySelectorAll<HTMLElement>('.phones-row')].map((r) => r.dataset.phoneId)
    expect(ids()).toEqual(['a'])
    push([A, B])
    expect(ids()).toEqual(['b', 'a'])
    push([])
    expect(ids()).toEqual([])
    expect(document.querySelector('.empty-state')).not.toBeNull()
  })

  it('disables pairing, with a hint, when the computer cannot keep the pairing safely', async () => {
    const { phones } = bridge({ secureStorage: false })
    await mount()
    const button = document.querySelector<HTMLButtonElement>('.phones-pair')!
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(phones.pair).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.mouseEnter(button)
      fireEvent.mouseMove(button)
    })
    expect(await screen.findByRole('tooltip', {}, { timeout: 1500 })).not.toBeNull()
  })

  it('keeps pairing enabled, with no hint, when the keystore is there', async () => {
    bridge()
    await mount()
    expect(document.querySelector<HTMLButtonElement>('.phones-pair')!.disabled).toBe(false)
  })
})

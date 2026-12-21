import { describe, expect, it, vi } from 'vitest'
import { createGateway, GATEWAY_LOCAL_NETWORK_DENIED, GatewayError } from './gateway'
import { createLocalNetworkCheck } from './localNetwork'

vi.mock('./native', () => ({ Companion: {} }))

describe('createLocalNetworkCheck', () => {
  it('passes when the permission is granted, or not needed', async () => {
    const ensure = vi.fn(async () => ({ granted: true }))
    await expect(createLocalNetworkCheck(ensure)()).resolves.toBeUndefined()
  })

  it('rejects with the denied code when refused', async () => {
    const check = createLocalNetworkCheck(async () => ({ granted: false }))
    await expect(check()).rejects.toMatchObject({ code: 'local_network_denied' })
  })

  it('shares one prompt between concurrent calls, then asks again later', async () => {
    let resolve!: (v: { granted: boolean }) => void
    const ensure = vi.fn(() => new Promise<{ granted: boolean }>((r) => (resolve = r)))
    const check = createLocalNetworkCheck(ensure)
    const both = Promise.all([check(), check()])
    resolve({ granted: true })
    await both
    expect(ensure).toHaveBeenCalledTimes(1)
    const next = check()
    resolve({ granted: true })
    await next
    expect(ensure).toHaveBeenCalledTimes(2)
  })

  it('lets a refusal be retried after the user allows it', async () => {
    const answers = [{ granted: false }, { granted: true }]
    const check = createLocalNetworkCheck(async () => answers.shift()!)
    await expect(check()).rejects.toBeInstanceOf(TypeError)
    await expect(check()).resolves.toBeUndefined()
  })

  it('surfaces through the gateway as its own code, not offline', async () => {
    const check = createLocalNetworkCheck(async () => ({ granted: false }))
    const gateway = createGateway({
      baseUrl: 'https://192.168.1.5:1',
      token: 't',
      fetch: async () => {
        await check()
        return new Response('{}')
      },
    })
    const err = await gateway.get('/x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect((err as GatewayError).code).toBe(GATEWAY_LOCAL_NETWORK_DENIED)
  })
})

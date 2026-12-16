/**
 * @fileoverview Holds PushService.getCredentialObservation to its contract: two instants kept in
 * memory, set by what a send showed of the provider's credentials, and nothing else — no token,
 * endpoint or device id.
 * @layer application
 */

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { INotificationLogRepository } from '../interfaces/notification-log-repository.interface'
import type { IPushProvider, PushSendOptions } from '../interfaces/push-provider.interface'

import { PushService } from './push.service'

const TOKEN_A = 'ExponentPushToken[secret-device-token-a]'
const TOKEN_B = 'ExponentPushToken[secret-device-token-b]'
const NOW = 1_700_000_000_000

const options: ResolvedNotificationOptions = {
  global: { redisNamespace: 'notification', defaultLocale: 'en' },
  audit: { swallowErrors: true, maskRecipient: (recipient: string): string => recipient },
  push: {}
}

const audit: INotificationLogRepository = {
  name: 'audit',
  create: async (): Promise<void> => undefined
}

type Reply = (send: PushSendOptions) => Promise<{ results: object[] }>

const serviceWith = (reply: Reply): PushService => {
  const provider = {
    name: 'expo',
    isConfigured: () => true,
    send: reply,
    fetchReceipts: async () => []
  } as unknown as IPushProvider
  return new PushService(options, provider, audit)
}

const input = { tenantId: 'tenant_a', tokens: [TOKEN_A, TOKEN_B], title: 't', body: 'b' }

const accept: Reply = async (send) => ({
  results: [send.tokens].flat().map((token) => ({ token, messageId: 'ticket' }))
})
const refuse: Reply = async (send) => ({
  results: [send.tokens].flat().map((token) => ({ token, reason: 'credentials', retryable: false }))
})
const mixed: Reply = async (send) => {
  const [first, second] = [send.tokens].flat()
  return {
    results: [
      { token: first, messageId: 'ticket' },
      { token: second, reason: 'credentials', retryable: false }
    ]
  }
}

describe('PushService.getCredentialObservation', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW)
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('says nothing was seen before any send', () => {
    expect(serviceWith(accept).getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: null,
      lastRefusedAt: null
    })
  })

  it('records the instant of a send that had a token accepted', async () => {
    const service = serviceWith(accept)

    await service.send(input)

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: NOW,
      lastRefusedAt: null
    })
  })

  it('records the instant of a send whose tokens all failed with reason credentials', async () => {
    const service = serviceWith(refuse)

    await service.send(input)

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: null,
      lastRefusedAt: NOW
    })
  })

  it('records both instants for a send with one token accepted and one refused', async () => {
    const service = serviceWith(mixed)

    await service.send(input)

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: NOW,
      lastRefusedAt: NOW
    })
  })

  it('does not take another failure reason for a refusal of the credentials', async () => {
    const service = serviceWith(async (send) => ({
      results: [send.tokens].flat().map((token) => ({
        token,
        reason: 'token_unregistered',
        retryable: false
      }))
    }))

    await service.send(input)

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: null,
      lastRefusedAt: null
    })
  })

  it('records a refusal the provider threw with reason credentials', async () => {
    const service = serviceWith(async () => {
      throw Object.assign(new Error('provider said no'), { reason: 'credentials' })
    })

    await expect(service.send(input)).rejects.toBeDefined()

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: null,
      lastRefusedAt: NOW
    })
  })

  it('does not record a throw that names no credentials reason', async () => {
    const service = serviceWith(async () => {
      throw new Error('unreachable')
    })

    await expect(service.send(input)).rejects.toBeDefined()

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: null,
      lastRefusedAt: null
    })
  })

  it('keeps the earlier instant of the other kind when a later send shows the opposite', async () => {
    let reply: Reply = accept
    const service = serviceWith((send) => reply(send))
    await service.send(input)
    jest.spyOn(Date, 'now').mockReturnValue(NOW + 5_000)
    reply = refuse

    await service.send(input)

    expect(service.getCredentialObservation()).toStrictEqual({
      lastAcceptedAt: NOW,
      lastRefusedAt: NOW + 5_000
    })
  })

  it('does not call the provider and carries no token, endpoint or device id', async () => {
    const send = jest.fn(mixed)
    const service = serviceWith(send)
    await service.send({ ...input, data: { endpoint: 'https://push.example/secret-endpoint' } })
    send.mockClear()

    const serialized = JSON.stringify(service.getCredentialObservation())

    expect(send).not.toHaveBeenCalled()
    for (const secret of [TOKEN_A, TOKEN_B, 'secret-endpoint', 'secret-device', 'device']) {
      expect(serialized).not.toContain(secret)
    }
    expect(Object.keys(service.getCredentialObservation()).sort()).toStrictEqual([
      'lastAcceptedAt',
      'lastRefusedAt'
    ])
  })
})

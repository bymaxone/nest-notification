/**
 * @fileoverview Holds the push send failure line to its contract: one warning per failed send,
 * thrown or answered, carrying closed values and counts and nothing a device, a message, a credential
 * or a provider wrote.
 * @layer application
 */

import { Logger } from '@nestjs/common'

import type { PushFailureReason } from '../../shared/types/push.types'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { INotificationLogRepository } from '../interfaces/notification-log-repository.interface'
import type { IPushProvider, PushSendOptions } from '../interfaces/push-provider.interface'
import { ExpoPushProvider } from '../providers/expo-push.provider'
import { loggedEvent } from '../__tests__/logged'

import { PushService } from './push.service'

const SENTINEL = 'sentinel-secret-9f3a'
const TOKEN_A = `ExponentPushToken[${SENTINEL}-a]`
const TOKEN_B = `ExponentPushToken[${SENTINEL}-b]`
const EVENT = 'NOTIFICATION_PUSH_SEND_FAILED'

const options: ResolvedNotificationOptions = {
  global: { redisNamespace: 'notification', defaultLocale: 'en' },
  audit: { swallowErrors: true, maskRecipient: (recipient: string): string => recipient },
  push: {}
}

const audit: INotificationLogRepository = { name: 'audit', create: async () => undefined }

/** A provider that answers each token with the result the case gives it. */
function answering(results: (token: string) => Record<string, unknown>): IPushProvider {
  return {
    name: 'expo',
    isConfigured: () => true,
    send: async (send: PushSendOptions) =>
      ({
        results: [send.tokens].flat().map((token) => ({ token, ...results(token) }))
      }) as never
  }
}

/** A provider whose send throws what the case gives it. */
function throwing(error: unknown): IPushProvider {
  return {
    name: 'expo',
    isConfigured: () => true,
    send: () => Promise.reject(error)
  }
}

const message = {
  tenantId: 'tenant_a',
  tokens: [TOKEN_A, TOKEN_B],
  title: `title ${SENTINEL}`,
  body: `body ${SENTINEL}`,
  data: { secret: SENTINEL }
}

describe('PushService send failure line', () => {
  let lines: Record<string, unknown>[]

  beforeEach(() => {
    lines = []
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => {
      lines.push(args[0] as Record<string, unknown>)
    })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const send = (provider: IPushProvider, input = message): Promise<unknown> =>
    new PushService(options, provider, audit).send(input)

  const mine = (): Record<string, unknown>[] =>
    lines.filter((line) => loggedEvent([line]) === EVENT)

  describe('a send the provider threw for', () => {
    it('should log one warning with the reason, the counts and no retry for a credential refusal', async () => {
      const error = Object.assign(new Error(`leak ${SENTINEL}`), { reason: 'credentials' })

      await send(throwing(error)).catch(() => undefined)

      expect(mine()).toEqual([
        {
          provider: 'expo',
          reason: 'credentials',
          retryable: false,
          tokens: 2,
          failed: 2,
          answered: false,
          event: EVENT,
          message: expect.stringContaining('[PUSH_SEND_FAILED]')
        }
      ])
    })

    it('should still log when the audit write fails and the host asked to hear of it', async () => {
      const failing: INotificationLogRepository = {
        name: 'audit',
        create: () => Promise.reject(new Error('audit store down'))
      }
      const strict = { ...options, audit: { ...options.audit, swallowErrors: false } }
      const error = Object.assign(new Error('refused'), { reason: 'credentials' })

      await new PushService(strict, throwing(error), failing).send(message).catch(() => undefined)

      expect(mine()).toHaveLength(1)
      expect(mine()[0]).toMatchObject({ reason: 'credentials', answered: false })
    })

    it('should say a retry can succeed when the provider was unreachable', async () => {
      const error = Object.assign(new Error('down'), {
        reason: 'provider_unavailable',
        code: 'EUNAVAILABLE'
      })

      await send(throwing(error)).catch(() => undefined)

      expect(mine()[0]).toMatchObject({ reason: 'provider_unavailable', retryable: true })
    })

    it.each([
      ['no reason at all', new Error('x')],
      [
        'a reason outside the closed set',
        Object.assign(new Error('x'), { reason: `bad ${SENTINEL}` })
      ],
      ['a reason that is not text', Object.assign(new Error('x'), { reason: 7 })],
      ['a value that is not an error', undefined]
    ])('should log `unknown` for %s', async (_name, error) => {
      await send(throwing(error)).catch(() => undefined)

      expect(mine()[0]).toMatchObject({ reason: 'unknown' })
    })

    it('should log unknown when reading the reason throws', async () => {
      const error = new Error('x')
      Object.defineProperty(error, 'reason', {
        get: () => {
          throw new Error('getter')
        }
      })

      await send(throwing(error)).catch(() => undefined)

      expect(mine()[0]).toMatchObject({ reason: 'unknown' })
    })

    it('should count only the tokens that reached the provider', async () => {
      const error = Object.assign(new Error('x'), { reason: 'credentials' })

      await send(throwing(error), { ...message, tokens: [TOKEN_A, ''] }).catch(() => undefined)

      expect(mine()[0]).toMatchObject({ tokens: 1, failed: 1 })
    })

    it('should still throw the same PUSH_SEND_FAILED when the logger throws', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {
        throw new Error('logger down')
      })

      await expect(send(throwing(new Error('x')))).rejects.toMatchObject({
        code: 'notification.push_send_failed'
      })
    })
  })

  describe('a send the provider answered', () => {
    it('should log once for a batch where every token failed for a credential reason', async () => {
      const provider = answering(() => ({ reason: 'credentials', retryable: false }))

      const answer = await send(provider)

      expect(answer).toMatchObject({
        results: [{ reason: 'credentials' }, { reason: 'credentials' }]
      })
      expect(mine()).toEqual([
        {
          provider: 'expo',
          reason: 'credentials',
          retryable: false,
          tokens: 2,
          failed: 2,
          answered: true,
          event: EVENT,
          message: expect.stringContaining('[PUSH_SEND_FAILED]')
        }
      ])
    })

    it('should name mixed reasons as `mixed` and retry only when every failure is retryable', async () => {
      const reasons: PushFailureReason[] = ['rate_limited', 'provider_unavailable']
      let next = 0
      const provider = answering(() => ({ reason: reasons[next++], retryable: true }))

      await send(provider)

      expect(mine()[0]).toMatchObject({ reason: 'mixed', retryable: true })
    })

    it('should not call a send retryable when one failure is not', async () => {
      const retryables = [true, false]
      let next = 0
      const provider = answering(() => ({ reason: 'rate_limited', retryable: retryables[next++] }))

      await send(provider)

      expect(mine()[0]).toMatchObject({ reason: 'rate_limited', retryable: false })
    })

    it('should write `unknown` for a reason the provider made up', async () => {
      await send(answering(() => ({ reason: `made up ${SENTINEL}`, retryable: false })))

      expect(mine()[0]).toMatchObject({ reason: 'unknown' })
    })

    it('should write nothing when every token failed only for a reason of its own', async () => {
      await send(answering(() => ({ reason: 'token_unregistered', retryable: false })))

      expect(mine()).toEqual([])
    })

    it('should write a line when every token failed because the payload is too big', async () => {
      await send(answering(() => ({ reason: 'message_too_big', retryable: false })))

      expect(mine()[0]).toMatchObject({ reason: 'message_too_big', answered: true })
    })

    it('should write a line for tokens that fail for a mix of token reasons and a provider reason', async () => {
      const reasons: PushFailureReason[] = ['token_unregistered', 'credentials']
      let next = 0

      await send(answering(() => ({ reason: reasons[next++], retryable: false })))

      expect(mine()[0]).toMatchObject({ reason: 'mixed' })
    })

    it('should write nothing when one token was accepted', async () => {
      let next = 0
      await send(
        answering((token) =>
          next++ === 0 ? { messageId: `id-${token}` } : { reason: 'credentials', retryable: false }
        )
      )

      expect(mine()).toEqual([])
    })

    it('should write nothing when no token reached the provider', async () => {
      const provider = answering(() => ({ reason: 'credentials', retryable: false }))
      const spy = jest.spyOn(provider, 'send')

      await send(provider, { ...message, tokens: ['', 'a\x01b'] })

      expect(spy).not.toHaveBeenCalled()
      expect(mine()).toEqual([])
    })

    it('should write nothing for a send that succeeded', async () => {
      await send(answering((token) => ({ messageId: `id-${token}` })))

      expect(mine()).toEqual([])
    })
  })

  describe('what the line never carries', () => {
    it.each([
      [
        'a thrown send',
        () =>
          throwing(
            Object.assign(new Error(`leak ${SENTINEL}`), { reason: 'credentials', code: SENTINEL })
          )
      ],
      [
        'an answered send',
        () => answering(() => ({ reason: 'credentials', retryable: false, error: SENTINEL }))
      ]
    ])('should not hold a token, the message or the provider text on %s', async (_name, make) => {
      await send(make()).catch(() => undefined)

      expect(mine()).toHaveLength(1)
      expect(JSON.stringify(lines)).not.toContain(SENTINEL)
    })

    it('should bound a provider name the host supplied', async () => {
      const provider = { ...throwing(new Error('x')), name: `a\nb${'z'.repeat(300)}` }

      await send(provider).catch(() => undefined)

      const name = String(mine()[0]?.provider)
      expect(name).not.toContain('\n')
      expect(name.length).toBeLessThanOrEqual(2201)
    })
  })

  describe('with the Expo adapter', () => {
    const wire = (status: number, body: unknown): typeof fetch =>
      (async () => new Response(JSON.stringify(body), { status })) as typeof fetch

    it('should log one line when the service rejects the credentials', async () => {
      const provider = new ExpoPushProvider({
        fetch: wire(401, { errors: [{ code: 'UNAUTHORIZED', message: SENTINEL }] })
      })

      await send(provider).catch(() => undefined)

      expect(mine()).toHaveLength(1)
      expect(mine()[0]).toMatchObject({
        provider: 'expo',
        reason: 'credentials',
        retryable: false,
        answered: false
      })
      expect(JSON.stringify(lines)).not.toContain(SENTINEL)
    })

    it('should log one line, not one per token, when every ticket is refused for credentials', async () => {
      const ticket = {
        status: 'error',
        message: SENTINEL,
        details: { error: 'InvalidCredentials' }
      }
      const provider = new ExpoPushProvider({ fetch: wire(200, { data: [ticket, ticket] }) })

      const answer = await send(provider)

      expect(answer).toMatchObject({
        results: [{ reason: 'credentials' }, { reason: 'credentials' }]
      })
      expect(mine()).toHaveLength(1)
      expect(mine()[0]).toMatchObject({ reason: 'credentials', answered: true, failed: 2 })
      expect(JSON.stringify(lines)).not.toContain(SENTINEL)
    })
  })
})

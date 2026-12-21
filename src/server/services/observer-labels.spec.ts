/**
 * @fileoverview Holds the services to what they hand the observer for the metric labels: the
 * template key of an email template send, the purpose of a code event, and the failed push tokens
 * by closed reason, and nothing that can carry a recipient, a token or free text.
 * @layer application
 */

import type { INotificationObserver } from '../interfaces/notification-observer.interface'
import type { IPushProvider, PushSendOptions } from '../interfaces/push-provider.interface'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'

import {
  baseInput,
  makeAudit,
  makeOptions,
  makeProvider,
  makeRenderer
} from './__tests__/email-service.fixtures'
import {
  makeAudit as makeOtpAudit,
  makeOptions as makeOtpOptions,
  ref
} from './__tests__/otp-service.fixtures'
import { EmailService } from './email.service'
import { OtpService } from './otp.service'
import { PushService } from './push.service'

const TOKEN_A = 'ExponentPushToken[secret-device-token-a]'
const TOKEN_B = 'ExponentPushToken[secret-device-token-b]'

function observer(): jest.Mocked<Required<INotificationObserver>> {
  return {
    onSend: jest.fn(),
    onOtp: jest.fn(),
    onPushFailures: jest.fn(),
    span: jest.fn(async (_name, _attributes, run) => run())
  } as never
}

describe('EmailService template label', () => {
  const email = (seen: INotificationObserver): EmailService =>
    new EmailService(makeOptions(), makeProvider(), makeRenderer(), makeAudit(), seen)

  it('should report the key of a template send on a sent send', async () => {
    const seen = observer()

    await email(seen).sendTemplate({
      tenantId: 't',
      to: 'jane@acme.com',
      template: 'welcome',
      data: {}
    })

    expect(seen.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'sent', template: 'welcome' })
    )
  })

  it('should report the key of a template send that was rejected', async () => {
    const seen = observer()
    const renderer = makeRenderer()
    renderer.hasTemplate.mockResolvedValue(false)

    await new EmailService(makeOptions(), makeProvider(), renderer, makeAudit(), seen)
      .sendTemplate({ tenantId: 't', to: 'jane@acme.com', template: 'missing', data: {} })
      .catch(() => undefined)

    expect(seen.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'rejected', template: 'missing' })
    )
  })

  it('should report the key of a template send the provider failed', async () => {
    const seen = observer()
    const provider = makeProvider()
    provider.send.mockRejectedValue(new Error('provider down'))

    await new EmailService(makeOptions(), provider, makeRenderer(), makeAudit(), seen)
      .sendTemplate({ tenantId: 't', to: 'jane@acme.com', template: 'welcome', data: {} })
      .catch(() => undefined)

    expect(seen.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failed', template: 'welcome' })
    )
  })

  it('should report no template for a send that names none', async () => {
    const seen = observer()

    await email(seen).send(baseInput)

    expect(seen.onSend.mock.calls[0]?.[0]).not.toHaveProperty('template')
  })

  it('should report no template when the template of the input is not a string', async () => {
    const seen = observer()

    await email(seen)
      .sendTemplate({ tenantId: 't', to: 'jane@acme.com', template: 7 as never, data: {} })
      .catch(() => undefined)

    expect(seen.onSend.mock.calls[0]?.[0]).not.toHaveProperty('template')
  })

  it('should read the template key once, so a getter that changes its answer cannot reach the label', async () => {
    const seen = observer()
    let reads = 0
    const hostile = {
      tenantId: 't',
      to: 'jane@acme.com',
      data: {},
      get template(): string {
        reads += 1
        return reads === 1 ? 'welcome' : 'jane@acme.com'
      }
    }

    await email(seen).sendTemplate(hostile)

    expect(seen.onSend).toHaveBeenCalledWith(expect.objectContaining({ template: 'welcome' }))
  })
})

describe('OtpService purpose label', () => {
  const build = (seen: INotificationObserver, perPurpose = {}): OtpService =>
    new OtpService(
      makeOtpOptions({ resendCooldownSeconds: 0, perPurpose }),
      new InMemoryOtpStorage(),
      makeOtpAudit(),
      undefined,
      seen
    )

  it('should report the canonical purpose of an issued and of a refused code', async () => {
    const seen = observer()
    const service = build(seen)

    await service.generate({ ...ref, deliverVia: 'manual' })
    await service.verify({ ...ref, code: 'wrong' })

    expect(seen.onOtp.mock.calls.map((call) => call[0])).toEqual([
      { event: 'issued', purpose: 'email_verification' },
      { event: 'failed', purpose: 'email_verification' }
    ])
  })

  it('should report a purpose registered through perPurpose under its own key', async () => {
    const seen = observer()
    const service = build(seen, {
      tenant_login: {
        length: 6,
        codeType: 'numeric',
        ttlSeconds: 300,
        maxAttempts: 5,
        resendCooldownSeconds: 0
      }
    })

    await service.generate({ ...ref, purpose: 'tenant_login', deliverVia: 'manual' })

    expect(seen.onOtp).toHaveBeenCalledWith({ event: 'issued', purpose: 'tenant_login' })
  })

  it('should read the purpose of a verification once, so a hostile getter cannot reach the label', async () => {
    const seen = observer()
    const service = build(seen)
    await service.generate({ ...ref, deliverVia: 'manual' })
    let reads = 0
    const hostile = {
      tenantId: ref.tenantId,
      recipient: ref.recipient,
      code: 'wrong',
      get purpose(): string {
        reads += 1
        return reads === 1 ? 'email_verification' : 'jane@acme.com'
      }
    }

    await service.verify(hostile)

    expect(seen.onOtp).toHaveBeenLastCalledWith({ event: 'failed', purpose: 'email_verification' })
  })
})

describe('PushService failure reasons', () => {
  const options = {
    global: { redisNamespace: 'notification', defaultLocale: 'en' },
    audit: { swallowErrors: true, maskRecipient: (recipient: string): string => recipient },
    push: {}
  } as never

  const input = { tenantId: 'tenant_a', tokens: [TOKEN_A, TOKEN_B], title: 't', body: 'b' }

  const provider = (send: IPushProvider['send']): IPushProvider => ({
    name: 'expo',
    isConfigured: () => true,
    send,
    fetchReceipts: async () => []
  })

  const service = (send: IPushProvider['send'], seen: INotificationObserver): PushService =>
    new PushService(options, provider(send), { name: 'audit', create: async () => undefined }, seen)

  it('should report each failed token under its closed reason and nothing about the token', async () => {
    const seen = observer()
    const send = async (options: PushSendOptions): Promise<never> => {
      const [first = '', second = ''] = [options.tokens].flat()
      return {
        results: [
          { token: first, reason: 'token_unregistered', retryable: false },
          { token: second, reason: 'credentials', retryable: false }
        ]
      } as never
    }

    await service(send, seen).send(input)

    expect(seen.onPushFailures).toHaveBeenCalledTimes(1)
    const event = seen.onPushFailures.mock.calls[0]?.[0]
    expect(event).toEqual({ reasons: { token_unregistered: 1, credentials: 1 } })
    expect(JSON.stringify(event)).not.toContain('secret-device-token')
  })

  it('should report no failures for a send every token of which was accepted', async () => {
    const seen = observer()
    const send = async (options: PushSendOptions): Promise<never> =>
      ({
        results: [options.tokens].flat().map((token) => ({ token, messageId: 'ticket' }))
      }) as never

    await service(send, seen).send(input)

    expect(seen.onPushFailures).not.toHaveBeenCalled()
  })

  it('should report every token under the reason a thrown provider error names', async () => {
    const seen = observer()

    await service(async () => {
      throw Object.assign(new Error(`boom ${TOKEN_A}`), { reason: 'credentials' })
    }, seen)
      .send(input)
      .catch(() => undefined)

    expect(seen.onPushFailures).toHaveBeenCalledTimes(1)
    const event = seen.onPushFailures.mock.calls[0]?.[0]
    expect(event).toEqual({ reasons: { credentials: 2 } })
    expect(JSON.stringify(event)).not.toContain('secret-device-token')
  })

  it('should count a token refused before the send together with the ones a thrown error took down', async () => {
    const seen = observer()

    await service(async () => {
      throw new Error('boom')
    }, seen)
      .send({ ...input, tokens: [TOKEN_A, 'bad\ntoken'] })
      .catch(() => undefined)

    expect(seen.onPushFailures.mock.calls[0]?.[0]).toEqual({
      reasons: { token_invalid: 1, unknown: 1 }
    })
  })

  it('should add the tokens a thrown token_invalid error took down to the one refused before the send', async () => {
    const seen = observer()

    await service(async () => {
      throw Object.assign(new Error('boom'), { reason: 'token_invalid' })
    }, seen)
      .send({ ...input, tokens: [TOKEN_A, 'bad\ntoken'] })
      .catch(() => undefined)

    expect(seen.onPushFailures.mock.calls[0]?.[0]).toEqual({ reasons: { token_invalid: 2 } })
  })

  it('should count every token under token_invalid when a thrown error names it and none was refused', async () => {
    const seen = observer()

    await service(async () => {
      throw Object.assign(new Error('boom'), { reason: 'token_invalid' })
    }, seen)
      .send(input)
      .catch(() => undefined)

    expect(seen.onPushFailures.mock.calls[0]?.[0]).toEqual({ reasons: { token_invalid: 2 } })
  })

  it('should not let an observer that throws on the failures change what the send returns', async () => {
    const seen = {
      onSend: jest.fn(),
      onPushFailures: jest.fn(() => {
        throw new Error('observer broke')
      })
    }
    const send = async (options: PushSendOptions): Promise<never> =>
      ({
        results: [options.tokens]
          .flat()
          .map((token) => ({ token, reason: 'credentials', retryable: false }))
      }) as never

    await expect(service(send, seen).send(input)).resolves.toMatchObject({
      results: expect.any(Array)
    })
    expect(seen.onPushFailures).toHaveBeenCalledTimes(1)
  })

  it('should work with an observer that has no onPushFailures', async () => {
    const send = async (options: PushSendOptions): Promise<never> =>
      ({
        results: [options.tokens]
          .flat()
          .map((token) => ({ token, reason: 'credentials', retryable: false }))
      }) as never

    await expect(service(send, { onSend: jest.fn() }).send(input)).resolves.toBeDefined()
  })
})

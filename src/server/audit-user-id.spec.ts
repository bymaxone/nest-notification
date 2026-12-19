/**
 * @fileoverview Holds every call whose audit entry carries a `userId` to the one rule a stored
 * `userId` is held to: a value that is too long, holds a control character or is ill-formed UTF-16
 * is refused before anything is sent, stored or audited, and one at the bound is recorded as given.
 * @layer test
 */

import { resolveOptions } from './config/resolved-options'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from './interfaces/notification-log-repository.interface'
import type { IPushProvider } from './interfaces/push-provider.interface'
import { InMemoryNotificationPreferenceStore } from './preferences/in-memory-preference.store'
import { NotificationPreferencesService } from './preferences/notification-preferences.service'
import { InMemoryOtpStorage } from './providers/in-memory-otp.storage'
import {
  baseInput,
  makeOptions,
  makeProvider,
  makeRenderer
} from './services/__tests__/email-service.fixtures'
import { EmailService } from './services/email.service'
import { OtpService } from './services/otp.service'
import { PushService } from './services/push.service'
import { MAX_ID_LENGTH } from './utils/scope-identifier'

const BAD: ReadonlyArray<[string, string]> = [
  ['a user one character over the bound', 'u'.repeat(MAX_ID_LENGTH + 1)],
  ['a user of a million characters', 'u'.repeat(1_000_000)],
  ['an empty user', ''],
  ['a user with a newline', 'u1\nINJECTED'],
  ['a user with a NUL', 'u\u00001'],
  ['a user with a lone surrogate', 'u-\ud800']
]
const LIMIT = 'u'.repeat(MAX_ID_LENGTH)

function recorder(): { entries: NotificationLogEntry[]; audit: INotificationLogRepository } {
  const entries: NotificationLogEntry[] = []
  return {
    entries,
    audit: {
      name: 'audit',
      create: async (entry): Promise<void> => {
        entries.push(entry)
      }
    }
  }
}

/** Whether a call ended in the refusal of `userId`, naming the boundary that refused. */
async function refusedAs(call: () => Promise<unknown>, boundary: string): Promise<boolean> {
  try {
    await call()
    return false
  } catch (reason) {
    const { error } = (
      reason as { getResponse(): { error: { code: string; details: unknown } } }
    ).getResponse()
    return (
      error.code === 'notification.invalid_scope_identifier' &&
      JSON.stringify(error.details).includes(`"boundary":"${boundary}"`) &&
      JSON.stringify(error.details).includes('"parameter":"userId"')
    )
  }
}

/** Counts every method call a store receives, so a refusal can be shown to precede the store. */
function watch<T extends object>(store: T): { store: T; used: () => string[] } {
  const names = Object.getOwnPropertyNames(Object.getPrototypeOf(store)).filter(
    (name) =>
      name !== 'constructor' && typeof (store as Record<string, unknown>)[name] === 'function'
  )
  const spies = names.map((name) => [name, jest.spyOn(store as never, name as never)] as const)
  return {
    store,
    used: () => spies.filter(([, spy]) => spy.mock.calls.length > 0).map(([name]) => name)
  }
}

describe('the audit entry of EmailService', () => {
  const calls: ReadonlyArray<
    [string, (service: EmailService, userId: string) => Promise<unknown>]
  > = [
    ['send', (service, userId) => service.send({ ...baseInput, userId })],
    [
      'sendTemplate',
      (service, userId) =>
        service.sendTemplate({
          tenantId: 'tenant_a',
          to: 'jane@acme.com',
          template: 'welcome',
          data: {},
          userId
        })
    ]
  ]

  describe.each(calls)('%s', (_name, call) => {
    it.each(BAD)(
      'should refuse %s before the provider, the renderer or the audit sink',
      async (_label, userId) => {
        const provider = makeProvider()
        const renderer = makeRenderer()
        const sink = recorder()
        const service = new EmailService(makeOptions(), provider, renderer, sink.audit)

        expect(await refusedAs(() => call(service, userId), 'EmailService')).toBe(true)
        expect(provider.send).not.toHaveBeenCalled()
        expect(renderer.render).not.toHaveBeenCalled()
        expect(sink.entries).toEqual([])
      }
    )

    it('should record a user at the bound as given', async () => {
      const sink = recorder()
      const service = new EmailService(makeOptions(), makeProvider(), makeRenderer(), sink.audit)

      await call(service, LIMIT)

      expect(sink.entries.map((entry) => entry.userId)).toEqual([LIMIT])
    })
  })
})

describe('the audit entry of OtpService', () => {
  const base = { tenantId: 'tenant_a', recipient: 'jane@acme.com', purpose: 'email_verification' }
  const calls: ReadonlyArray<[string, (service: OtpService, userId: string) => Promise<unknown>]> =
    [
      [
        'generate',
        (service, userId) => service.generate({ ...base, deliverVia: 'manual', userId })
      ],
      ['resend', (service, userId) => service.resend({ ...base, deliverVia: 'manual', userId })],
      ['verify', (service, userId) => service.verify({ ...base, code: '123456', userId })],
      ['consume', (service, userId) => service.consume({ ...base, userId })]
    ]

  function serviceOver(
    sink: INotificationLogRepository,
    storage: InMemoryOtpStorage = new InMemoryOtpStorage()
  ): OtpService {
    const options = resolveOptions({
      otp: { storage: InMemoryOtpStorage },
      audit: { repository: sink }
    })
    return new OtpService(options, storage, sink)
  }

  describe.each(calls)('%s', (_name, call) => {
    it.each(BAD)('should refuse %s before the store or the audit sink', async (_label, userId) => {
      const sink = recorder()
      const watched = watch(new InMemoryOtpStorage())

      expect(
        await refusedAs(() => call(serviceOver(sink.audit, watched.store), userId), 'OtpService')
      ).toBe(true)
      expect(watched.used()).toEqual([])
      expect(sink.entries).toEqual([])
    })
  })

  it('should record a user at the bound as given', async () => {
    const sink = recorder()

    await serviceOver(sink.audit).generate({ ...base, deliverVia: 'manual', userId: LIMIT })

    expect(sink.entries.map((entry) => entry.userId)).toEqual([LIMIT])
  })
})

describe('the audit entry of PushService', () => {
  const provider = (send: jest.Mock): IPushProvider => ({
    name: 'expo',
    isConfigured: () => true,
    send: send as never
  })
  const options = resolveOptions({
    push: { provider: {} as never },
    audit: { repository: recorder().audit }
  })

  it.each(BAD)('should refuse %s before the provider or the audit sink', async (_label, userId) => {
    const send = jest.fn()
    const sink = recorder()
    const service = new PushService(options, provider(send), sink.audit)

    expect(
      await refusedAs(
        () =>
          service.send({
            tenantId: 'tenant_a',
            tokens: ['ExponentPushToken[a]'],
            title: 'T',
            body: 'B',
            userId
          }),
        'PushService'
      )
    ).toBe(true)
    expect(send).not.toHaveBeenCalled()
    expect(sink.entries).toEqual([])
  })

  it('should record a user at the bound as given', async () => {
    const sink = recorder()
    const send = jest.fn(async () => ({
      results: [{ token: 'ExponentPushToken[a]', messageId: 'm' }]
    }))
    const service = new PushService(options, provider(send), sink.audit)

    await service.send({
      tenantId: 'tenant_a',
      tokens: ['ExponentPushToken[a]'],
      title: 'T',
      body: 'B',
      userId: LIMIT
    })

    expect(sink.entries.map((entry) => entry.userId)).toEqual([LIMIT])
  })
})

describe('the audit entry of NotificationPreferencesService', () => {
  function serviceOver(
    sink: INotificationLogRepository,
    store: InMemoryNotificationPreferenceStore = new InMemoryNotificationPreferenceStore()
  ): NotificationPreferencesService {
    const resolved = resolveOptions({
      preferences: {
        events: [{ key: 'x', channels: ['email'], defaults: {} }],
        store: store as never
      },
      audit: { repository: sink, swallowErrors: true }
    })
    return new NotificationPreferencesService(resolved, sink, store)
  }
  const scope = (userId: string): { tenantId: string; userId: string } => ({
    tenantId: 't1',
    userId
  })
  const calls: ReadonlyArray<
    [string, (service: NotificationPreferencesService, userId: string) => Promise<unknown>]
  > = [
    ['get', (service, userId) => service.get(scope(userId))],
    [
      'isAllowed',
      (service, userId) => service.isAllowed({ ...scope(userId), event: 'x', channel: 'email' })
    ],
    ['resolve', (service, userId) => service.resolve({ ...scope(userId), event: 'x' })],
    [
      'update',
      (service, userId) =>
        service.update({
          ...scope(userId),
          changes: [{ event: 'x', channel: 'email', isEnabled: false }]
        })
    ],
    ['reset', (service, userId) => service.reset(scope(userId))]
  ]

  describe.each(calls)('%s', (_name, call) => {
    it.each(BAD)('should refuse %s before the store or the audit sink', async (_label, userId) => {
      const sink = recorder()
      const watched = watch(new InMemoryNotificationPreferenceStore())

      expect(
        await refusedAs(
          () => call(serviceOver(sink.audit, watched.store), userId),
          'NotificationPreferencesService'
        )
      ).toBe(true)
      expect(watched.used()).toEqual([])
      expect(sink.entries).toEqual([])
    })
  })

  it('should record a user at the bound as given', async () => {
    const sink = recorder()

    await serviceOver(sink.audit).update({
      ...scope(LIMIT),
      changes: [{ event: 'x', channel: 'email', isEnabled: false }]
    })

    expect(sink.entries.map((entry) => entry.userId)).toEqual([LIMIT])
  })
})

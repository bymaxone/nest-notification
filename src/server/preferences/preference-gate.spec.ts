/**
 * @fileoverview Holds the send paths to the preference check: a send whose `preference` refuses it
 * reaches no provider and is reported as skipped, and a send without one is made as before.
 * @layer test
 */

import { Logger } from '@nestjs/common'
import type { CallHandler, ExecutionContext } from '@nestjs/common'
import { firstValueFrom, of } from 'rxjs'

import { resolveOptions, type ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationAuditInterceptor } from '../interceptors/notification-audit.interceptor'
import type { NotificationException } from '../errors/notification-exception'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import type { INotificationObserver } from '../interfaces/notification-observer.interface'
import type { INotificationPreferenceStore } from '../interfaces/notification-preference-store.interface'
import type { NotificationEventDefinition } from '../interfaces/notification-preferences.interface'
import type {
  IPushProvider,
  PushSendOptions,
  PushSendResult
} from '../interfaces/push-provider.interface'
import {
  baseInput,
  makeAudit,
  makeOptions,
  makeProvider,
  makeRenderer
} from '../services/__tests__/email-service.fixtures'
import { EmailService } from '../services/email.service'
import { NotificationService } from '../services/notification.service'
import { PushService } from '../services/push.service'

import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import * as gate from './preference-gate'
import { NotificationPreferencesService } from './notification-preferences.service'

const EVENTS: NotificationEventDefinition[] = [
  { key: 'comment.created', channels: ['email', 'push'], defaults: {} },
  { key: 'security.alert', channels: ['email', 'push'], defaults: {}, locked: ['email', 'push'] },
  { key: 'in.app.only', channels: ['in_app'], defaults: {} }
]

const PREFERENCE = { userId: 'u1', event: 'comment.created' }
const TOKEN = 'ExponentPushToken[secret-device-token]'
const PUSH = { tenantId: 'tenant_a', tokens: [TOKEN, TOKEN], title: 'T', body: 'B' }

const observerDouble = (): jest.Mocked<Required<INotificationObserver>> =>
  ({
    onSend: jest.fn(),
    onOtp: jest.fn(),
    span: jest.fn((_name, _attributes, run) => run())
  }) as never

const pushProvider = (): jest.Mocked<IPushProvider> => ({
  name: 'expo',
  isConfigured: jest.fn(() => true),
  send: jest.fn(async (send: PushSendOptions): Promise<PushSendResult> => ({
    results: [send.tokens].flat().map((token) => ({ token, messageId: 'ticket' }))
  })),
  fetchReceipts: jest.fn(async () => [])
})

interface Setup {
  /** `false` leaves the module without the `preferences` option. */
  isConfigured?: boolean
  swallowErrors?: boolean
}

/** One user who switched both channels of the event off. */
async function switchOff(preferences: NotificationPreferencesService | undefined): Promise<void> {
  await preferences?.update({
    tenantId: 'tenant_a',
    userId: 'u1',
    changes: [
      { event: 'comment.created', channel: 'email', isEnabled: false },
      { event: 'comment.created', channel: 'push', isEnabled: false }
    ]
  })
}

async function setup(options: Setup = {}) {
  const store = new InMemoryNotificationPreferenceStore()
  const audit = makeAudit()
  const observer = observerDouble()
  const provider = makeProvider()
  const renderer = makeRenderer()
  const devices = pushProvider()
  const preferenceOptions = resolveOptions({
    preferences: { events: EVENTS, store: store as never },
    audit: { repository: audit, swallowErrors: true }
  })
  const preferences =
    options.isConfigured === false
      ? undefined
      : new NotificationPreferencesService(preferenceOptions, audit, store)
  await switchOff(preferences)
  audit.create.mockClear()
  const base = makeOptions(
    {},
    { swallowErrors: options.swallowErrors ?? true, maskRecipient: () => 'masked' }
  )
  const resolved: ResolvedNotificationOptions = {
    ...base,
    push: {},
    ...(preferences ? { preferences: preferenceOptions.preferences } : {})
  } as ResolvedNotificationOptions
  const email = new EmailService(resolved, provider, renderer, audit, observer, preferences)
  const push = new PushService(resolved, devices, audit, observer, preferences)
  const entries = (): NotificationLogEntry[] => audit.create.mock.calls.map(([entry]) => entry)
  return {
    store,
    audit,
    observer,
    provider,
    renderer,
    devices,
    email,
    push,
    preferences,
    resolved,
    entries
  }
}

const down = (store: INotificationPreferenceStore): jest.SpyInstance =>
  jest.spyOn(store, 'get').mockRejectedValue(new Error('store down'))

const template = { tenantId: 'tenant_a', to: 'jane@acme.com', template: 'welcome', data: {} }

describe('a send its preference refuses', () => {
  it('reaches no provider, answers isSkipped, counts and audits it (email)', async () => {
    const { email, provider, observer, entries } = await setup()

    const result = await email.send({ ...baseInput, preference: PREFERENCE })

    expect(result).toStrictEqual({ messageId: '', isSkipped: true })
    expect(provider.send).not.toHaveBeenCalled()
    expect(observer.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'email', outcome: 'skipped' })
    )
    expect(entries()).toEqual([
      expect.objectContaining({
        tenantId: 'tenant_a',
        channel: 'email',
        verb: 'skipped',
        userId: 'u1',
        providerName: 'resend',
        metadata: { event: 'comment.created' }
      })
    ])
    expect(entries()[0]?.recipient).toBe('masked')
    expect('durationMs' in (entries()[0] ?? {})).toBe(false)
    expect(entries()[0]).not.toHaveProperty('purpose')
  })

  it('renders nothing for a template', async () => {
    const { email, provider, renderer, entries } = await setup()

    const result = await email.sendTemplate({ ...template, preference: PREFERENCE })

    expect(result).toStrictEqual({ messageId: '', isSkipped: true })
    expect(renderer.hasTemplate).not.toHaveBeenCalled()
    expect(renderer.render).not.toHaveBeenCalled()
    expect(provider.send).not.toHaveBeenCalled()
    expect(entries()).toHaveLength(1)
    expect(entries()[0]).toHaveProperty('purpose', 'welcome')
  })

  it('reaches no provider, answers no results and audits the device count (push)', async () => {
    const { push, devices, observer, entries } = await setup()

    const result = await push.send({ ...PUSH, preference: PREFERENCE })

    expect(result).toStrictEqual({ results: [], isSkipped: true })
    expect(devices.send).not.toHaveBeenCalled()
    expect(observer.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'push', outcome: 'skipped' })
    )
    expect(entries()).toEqual([
      expect.objectContaining({
        channel: 'push',
        verb: 'skipped',
        recipient: 'devices:2',
        userId: 'u1',
        providerName: 'expo',
        metadata: { tokens: 2, event: 'comment.created' }
      })
    ])
    expect(JSON.stringify(entries())).not.toContain(TOKEN)
  })

  it('is refused through dispatch with the mark on the result', async () => {
    const { email, push, provider, devices } = await setup()
    const service = new NotificationService(email, undefined, push)

    const mail = await service.dispatch({
      channel: 'email',
      tenantId: 'tenant_a',
      payload: { to: 'jane@acme.com', subject: 'S', html: '<p>B</p>', preference: PREFERENCE }
    })
    const rendered = await service.dispatch({
      channel: 'email',
      tenantId: 'tenant_a',
      payload: { to: 'jane@acme.com', template: 'welcome', preference: PREFERENCE }
    })
    const pushed = await service.dispatch({
      channel: 'push',
      tenantId: 'tenant_a',
      payload: { tokens: [TOKEN], title: 'T', body: 'B', preference: PREFERENCE }
    })

    expect(mail).toStrictEqual({ channel: 'email', messageId: '', isSkipped: true })
    expect(rendered).toStrictEqual({ channel: 'email', messageId: '', isSkipped: true })
    expect(pushed).toStrictEqual({ channel: 'push', result: { results: [], isSkipped: true } })
    expect(provider.send).not.toHaveBeenCalled()
    expect(devices.send).not.toHaveBeenCalled()
  })

  it('fails the send when its audit write fails and is not swallowed', async () => {
    const { email, push, audit } = await setup({ swallowErrors: false })
    audit.create.mockRejectedValue(new Error('audit down'))

    await expect(email.send({ ...baseInput, preference: PREFERENCE })).rejects.toMatchObject({
      code: 'notification.audit_log_failed'
    })
    await expect(push.send({ ...PUSH, preference: PREFERENCE })).rejects.toMatchObject({
      code: 'notification.audit_log_failed'
    })
  })

  it('counts a refusal whose audit write rejects the send as rejected, not skipped', async () => {
    const { email, push, audit, observer } = await setup({ swallowErrors: false })
    audit.create.mockRejectedValue(new Error('audit down'))

    await expect(email.send({ ...baseInput, preference: PREFERENCE })).rejects.toThrow()
    await expect(email.sendTemplate({ ...template, preference: PREFERENCE })).rejects.toThrow()
    await expect(push.send({ ...PUSH, preference: PREFERENCE })).rejects.toThrow()

    expect(observer.onSend.mock.calls.map(([report]) => [report.channel, report.outcome])).toEqual([
      ['email', 'rejected'],
      ['email', 'rejected'],
      ['push', 'rejected']
    ])
  })
})

describe('a send its preference allows', () => {
  it('is made for a user who switched nothing off', async () => {
    const { email, push, provider, devices } = await setup()
    const preference = { userId: 'u2', event: 'comment.created' }

    await expect(email.send({ ...baseInput, preference })).resolves.toStrictEqual({
      messageId: 'msg_1'
    })
    await expect(email.sendTemplate({ ...template, preference })).resolves.toStrictEqual({
      messageId: 'msg_1'
    })
    await expect(push.send({ ...PUSH, tokens: TOKEN, preference })).resolves.toStrictEqual({
      results: [{ token: TOKEN, messageId: 'ticket' }]
    })
    expect(provider.send).toHaveBeenCalledTimes(2)
    expect(devices.send).toHaveBeenCalledTimes(1)
  })

  it('is made for the same user id under another tenant', async () => {
    const { email, provider } = await setup()

    await email.send({ ...baseInput, tenantId: 'tenant_b', preference: PREFERENCE })

    expect(provider.send).toHaveBeenCalledTimes(1)
  })

  it('is made for a locked pair without reading the store', async () => {
    const { email, push, store, provider, devices } = await setup()
    const get = down(store)
    const preference = { userId: 'u1', event: 'security.alert' }

    await email.send({ ...baseInput, preference })
    await push.send({ ...PUSH, preference })

    expect(get).not.toHaveBeenCalled()
    expect(provider.send).toHaveBeenCalledTimes(1)
    expect(devices.send).toHaveBeenCalledTimes(1)
  })

  it('never hands the preference to a provider', async () => {
    const { email, push, provider, devices } = await setup()
    const preference = { userId: 'u2', event: 'comment.created' }

    await email.send({ ...baseInput, preference })
    await push.send({ ...PUSH, preference })

    expect(provider.send.mock.calls[0]?.[0]).not.toHaveProperty('preference')
    expect(devices.send.mock.calls[0]?.[0]).not.toHaveProperty('preference')
  })
})

describe('a send without preference', () => {
  it('calls the email provider before send() returns', async () => {
    const { email, provider } = await setup()

    const pending = email.send(baseInput)

    expect(provider.send).toHaveBeenCalledTimes(1)
    await pending
  })

  it('asks nothing, whatever the store holds, and answers what it did before', async () => {
    const { email, push, store, provider, devices, entries, observer } = await setup()
    const get = down(store)

    await expect(email.send(baseInput)).resolves.toStrictEqual({ messageId: 'msg_1' })
    await expect(email.sendTemplate(template)).resolves.toStrictEqual({ messageId: 'msg_1' })
    await expect(push.send({ ...PUSH, tokens: TOKEN })).resolves.toStrictEqual({
      results: [{ token: TOKEN, messageId: 'ticket' }]
    })

    expect(get).not.toHaveBeenCalled()
    expect(provider.send).toHaveBeenCalledTimes(2)
    expect(devices.send).toHaveBeenCalledTimes(1)
    expect(entries().map((entry) => entry.verb)).toEqual(['sent', 'sent', 'sent'])
    expect(observer.onSend.mock.calls.map(([report]) => report.outcome)).toEqual([
      'sent',
      'sent',
      'sent'
    ])
  })
})

describe('a send whose preference cannot be answered', () => {
  it('is rejected as unavailable when the store is down, and skips an unlisted channel', async () => {
    const { email, push, store, provider, devices, observer } = await setup()
    down(store)

    for (const send of [
      () => email.send({ ...baseInput, preference: PREFERENCE }),
      () => email.sendTemplate({ ...template, preference: PREFERENCE }),
      () => push.send({ ...PUSH, preference: PREFERENCE })
    ]) {
      await expect(send()).rejects.toMatchObject({
        code: 'notification.preference_store_unavailable'
      })
    }
    await expect(
      email.send({ ...baseInput, preference: { userId: 'u1', event: 'in.app.only' } })
    ).resolves.toStrictEqual({ messageId: '', isSkipped: true })

    expect(provider.send).not.toHaveBeenCalled()
    expect(devices.send).not.toHaveBeenCalled()
    expect(observer.onSend.mock.calls.map(([report]) => report.outcome)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'skipped'
    ])
  })

  it.each([
    ['an unknown event', { userId: 'u1', event: 'nope' }, 'notification.invalid_query'],
    ['a preference that is no object', 'u1', 'notification.invalid_query'],
    ['a null preference', null, 'notification.invalid_query'],
    [
      'a blank user',
      { userId: '', event: 'comment.created' },
      'notification.invalid_scope_identifier'
    ]
  ])('is rejected for %s', async (_name, preference, code) => {
    const { email, push, provider, devices } = await setup()

    await expect(
      email.send({ ...baseInput, preference: preference as never })
    ).rejects.toMatchObject({ code })
    await expect(push.send({ ...PUSH, preference: preference as never })).rejects.toMatchObject({
      code
    })

    expect(provider.send).not.toHaveBeenCalled()
    expect(devices.send).not.toHaveBeenCalled()
  })

  it('answers the input error before the preference', async () => {
    const { email, store } = await setup()
    const get = down(store)

    await expect(
      email.send({
        ...baseInput,
        to: Array.from({ length: 51 }, () => 'a@b.co'),
        preference: PREFERENCE
      })
    ).rejects.toMatchObject({ code: 'notification.email_invalid_recipient' })
    await expect(
      email.sendTemplate({ ...template, tenantId: ' ', preference: PREFERENCE })
    ).rejects.toMatchObject({ code: 'notification.invalid_scope_identifier' })
    expect(get).not.toHaveBeenCalled()
  })

  it('answers that email is not configured before asking about a template', async () => {
    const { resolved, provider, renderer, audit, preferences, store } = await setup()
    const get = down(store)
    const { email: _email, ...without } = resolved
    const service = new EmailService(without, provider, renderer, audit, undefined, preferences)

    await expect(
      service.sendTemplate({ ...template, preference: PREFERENCE })
    ).rejects.toMatchObject({ code: 'notification.email_provider_not_configured' })
    expect(get).not.toHaveBeenCalled()
  })
})

describe('a preference on a module without the preferences option', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('sends as before and warns once', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { email, push, provider, devices } = await setup({ isConfigured: false })

    await email.send({ ...baseInput, preference: PREFERENCE })
    await email.sendTemplate({ ...template, preference: PREFERENCE })
    await push.send({ ...PUSH, preference: PREFERENCE })

    expect(provider.send).toHaveBeenCalledTimes(2)
    expect(devices.send).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'NOTIFICATION_PREFERENCES_NOT_CONFIGURED',
        message: expect.stringContaining('[BYMAX_NOTIFICATION_PREFERENCES_NOT_CONFIGURED]')
      })
    )
  })
})

describe('NotificationAuditInterceptor on a refused send', () => {
  const run = async (channel: string, value: unknown): Promise<string | undefined> => {
    const audit = makeAudit()
    const interceptor = new NotificationAuditInterceptor(makeOptions(), audit)
    const input = { channel, tenantId: 'tenant_a', payload: { to: 'jane@acme.com' } }
    const context = {
      getType: () => 'rpc',
      getArgs: () => [input],
      switchToHttp: () => ({ getRequest: () => undefined }),
      getClass: () => Object,
      getHandler: () => run
    } as unknown as ExecutionContext
    const handler: CallHandler = { handle: () => of(value) }

    await firstValueFrom(interceptor.intercept(context, handler))
    return audit.create.mock.calls[0]?.[0].verb
  }

  it.each([
    ['email', { channel: 'email', messageId: '', isSkipped: true }, 'skipped'],
    ['push', { channel: 'push', result: { results: [], isSkipped: true } }, 'skipped'],
    ['email', { messageId: '', isSkipped: true }, 'skipped'],
    ['email', { channel: 'email', messageId: 'm' }, 'sent'],
    ['otp', { channel: 'otp', result: undefined }, 'sent'],
    ['email', { messageId: 'm', isSkipped: false }, 'sent'],
    ['push', { channel: 'push', result: { results: [], isSkipped: false } }, 'sent'],
    ['email', undefined, 'sent'],
    [
      'email',
      Object.defineProperty({}, 'result', {
        get: () => {
          throw new Error('unreadable')
        }
      }),
      'sent'
    ]
  ])('records %s %j as %s', async (channel, value, verb) => {
    await expect(run(channel, value)).resolves.toBe(verb)
  })
})

/** A promise the library cannot pin, so it names the boundary that asked. */
const unpinnable = (): Promise<undefined> => Object.freeze(Promise.resolve(undefined))

const plant = (): boolean => Reflect.set(Object.prototype, 'planted', true)

const boundaryOf = (pending: Promise<unknown>): Promise<unknown> =>
  pending.then(
    () => 'resolved',
    (error: NotificationException) =>
      (error.getResponse() as { error: { details?: { boundary?: string } } }).error.details
        ?.boundary
  )

describe('a refused send names the service that refused it', () => {
  afterEach(() => {
    Reflect.deleteProperty(Object.prototype, 'planted')
    Reflect.deleteProperty(Object.prototype, 'then')
    jest.restoreAllMocks()
  })

  it('says the preference is the field a send cannot use', async () => {
    const { email } = await setup()

    const error = await email.send({ ...baseInput, preference: 'u1' as never }).then(
      () => null,
      (reason: NotificationException) => reason.getResponse()
    )

    expect(error).toMatchObject({ error: { details: { field: 'preference' } } })
  })

  it.each([
    ['the check', 'skipped', unpinnable],
    ['the audit write', 'audit', unpinnable],
    ['a realm changed by the audit write', 'audit', async (): Promise<void> => void plant()],
    [
      'a realm changed by the check',
      'skipped',
      async (): Promise<object> => {
        // After the caller has its promise: a change made before would be refused there.
        await null
        plant()
        return { messageId: '', isSkipped: true }
      }
    ]
  ])('names EmailService when %s cannot be trusted', async (_name, method, stub) => {
    for (const send of ['send', 'sendTemplate'] as const) {
      const { email } = await setup()
      Reflect.set(email, method, stub)

      const boundary = boundaryOf(
        send === 'send'
          ? email.send({ ...baseInput, preference: PREFERENCE })
          : email.sendTemplate({ ...template, preference: PREFERENCE })
      )

      await expect(boundary).resolves.toBe('EmailService')
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
  })

  it('names EmailService when the answer of the preference cannot be pinned', async () => {
    const { email, preferences } = await setup()
    jest.spyOn(preferences!, 'isAllowed').mockReturnValue(unpinnable() as never)

    await expect(boundaryOf(email.send({ ...baseInput, preference: PREFERENCE }))).resolves.toBe(
      'EmailService'
    )
  })

  it('names EmailService when the gate itself cannot be pinned', async () => {
    const { email } = await setup()
    jest.spyOn(gate, 'refusalOf').mockReturnValue(unpinnable())

    await expect(boundaryOf(email.send({ ...baseInput, preference: PREFERENCE }))).resolves.toBe(
      'EmailService'
    )
  })

  it('refuses a push whose realm changed during the check, before its answer is resolved', async () => {
    const { push } = await setup()
    // The answer changes the realm the first time it is resolved and puts it back the second: only
    // a check made between the two sees the change.
    let reads = 0
    const answer = Object.defineProperty({ results: [], isSkipped: true }, 'then', {
      get: () => {
        reads += 1
        if (reads === 1) plant()
        else Reflect.deleteProperty(Object.prototype, 'planted')
        return undefined
      }
    })
    Reflect.set(push, 'skipped', async () => {
      await null
      return answer
    })

    await expect(boundaryOf(push.send({ ...PUSH, preference: PREFERENCE }))).resolves.toBe(
      'PushService'
    )
  })

  it('refuses a push before its answer is resolved on a realm the audit write changed', async () => {
    const { push } = await setup()
    // The accessor removes itself on its first read: only a check made before the answer is
    // resolved still sees it.
    Reflect.set(push, 'audit', async () => {
      Object.defineProperty(Object.prototype, 'then', {
        configurable: true,
        get: () => {
          Reflect.deleteProperty(Object.prototype, 'then')
          return undefined
        }
      })
    })

    await expect(boundaryOf(push.send({ ...PUSH, preference: PREFERENCE }))).resolves.toBe(
      'PushService'
    )
  })
})

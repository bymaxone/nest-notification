/**
 * @fileoverview Holds the writes of `NotificationPreferencesService`: what `update` and `reset`
 * validate, store and audit, how a concurrent write is answered and what a failure becomes.
 * @layer test
 */

import { Logger } from '@nestjs/common'

import { NotificationException } from '../errors/notification-exception'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import type { PreferencesWrite } from '../interfaces/notification-preference-store.interface'
import type {
  NotificationEventDefinition,
  PreferenceChange,
  PreferencesView
} from '../interfaces/notification-preferences.interface'
import { resolveOptions } from '../config/resolved-options'

import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import { NotificationPreferencesService } from './notification-preferences.service'

const EVENTS: NotificationEventDefinition[] = [
  { key: 'comment.created', channels: ['email', 'push', 'in_app'], defaults: { email: false } },
  { key: 'security.alert', channels: ['email', 'push'], defaults: {}, locked: ['email'] },
  { key: '__proto__', channels: ['push'], defaults: {} }
]

const SCOPE = { tenantId: 't1', userId: 'u1' }

const OFF_PUSH: PreferenceChange = { event: 'comment.created', channel: 'push', isEnabled: false }
const ON_EMAIL: PreferenceChange = { event: 'comment.created', channel: 'email', isEnabled: true }

type Sink = { name: string; create: jest.Mock<Promise<void>, [NotificationLogEntry]> }

const makeSink = (): Sink => ({
  name: 'sink',
  create: jest.fn(async (_entry: NotificationLogEntry): Promise<void> => undefined)
})

interface Built {
  service: NotificationPreferencesService
  store: InMemoryNotificationPreferenceStore
  sink: Sink
}

function build(
  options: {
    swallowErrors?: boolean
    maskRecipient?: (recipient: string) => string
    events?: NotificationEventDefinition[]
    store?: InMemoryNotificationPreferenceStore
  } = {}
): Built {
  const store = options.store ?? new InMemoryNotificationPreferenceStore()
  const sink = makeSink()
  const resolved = resolveOptions({
    preferences: { events: options.events ?? EVENTS, store: store as never },
    audit: {
      repository: sink,
      swallowErrors: options.swallowErrors ?? true,
      ...(options.maskRecipient ? { maskRecipient: options.maskRecipient } : {})
    }
  })
  return { service: new NotificationPreferencesService(resolved, sink, store), store, sink }
}

/** The cells a view reports as enabled, as `event:channel`. */
const enabled = (view: PreferencesView): string[] =>
  view.events.flatMap((event) =>
    Object.entries(event.channels)
      .filter(([, state]) => state.isEnabled)
      .map(([channel]) => `${event.key}:${channel}`)
  )

const rejectionOf = async (pending: Promise<unknown>): Promise<NotificationException> => {
  const error = await pending.then(
    () => null,
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(NotificationException)
  return error as NotificationException
}

const answerOf = async (pending: Promise<unknown>): Promise<unknown> =>
  (await rejectionOf(pending)).getResponse()

const body = (code: string, details?: object): object => ({
  error: expect.objectContaining({ code, ...(details ? { details } : {}) })
})

const entries = (sink: Sink): NotificationLogEntry[] => sink.create.mock.calls.map(([e]) => e)

describe('NotificationPreferencesService.update', () => {
  it('passes the audited recipient through the masker and keeps the userId', async () => {
    const { service, sink } = build({ maskRecipient: () => 'masked' })

    await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    expect(entries(sink)).toEqual([expect.objectContaining({ recipient: 'masked', userId: 'u1' })])
  })

  it('treats a masker that throws as a failed audit of a change that is stored', async () => {
    const maskRecipient = (): string => {
      throw new Error('mask down')
    }
    const { service, store } = build({ maskRecipient, swallowErrors: false })

    await expect(answerOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))).resolves.toEqual(
      body('notification.preference_audit_failed')
    )
    await expect(store.get('t1', 'u1')).resolves.toEqual(
      expect.objectContaining({ version: expect.any(Number) })
    )
  })

  it('tries the entry of every changed channel before it reports a failed audit', async () => {
    const { service, sink } = build({ swallowErrors: false })
    sink.create.mockRejectedValueOnce(new Error('sink down'))

    await expect(
      answerOf(service.update({ ...SCOPE, changes: [OFF_PUSH, ON_EMAIL] }))
    ).resolves.toEqual(body('notification.preference_audit_failed'))
    expect(entries(sink).map((entry) => entry.channel)).toEqual(['email', 'push'])
  })

  it('stores the cells the user set and answers the new view', async () => {
    const { service, store } = build()

    const view = await service.update({
      ...SCOPE,
      changes: [OFF_PUSH, ON_EMAIL, { event: '__proto__', channel: 'push', isEnabled: true }]
    })

    const row = await store.get('t1', 'u1')
    expect(Object.entries(row?.overrides ?? {})).toEqual([
      ['comment.created', { email: true, push: false }],
      ['__proto__', { push: true }]
    ])
    expect(view.version).toBe(row?.version)
    expect(view.version).toBeGreaterThan(0)
    expect(row?.updatedAt).toBeGreaterThan(0)
    expect(enabled(view)).toContain('comment.created:email')
    expect(enabled(view)).not.toContain('comment.created:push')
  })

  it('keeps an event named __proto__ as a key of the row', async () => {
    const { service, store } = build()

    await service.update({
      ...SCOPE,
      changes: [{ event: '__proto__', channel: 'push', isEnabled: false }]
    })

    const row = await store.get('t1', 'u1')
    expect(Object.keys(row?.overrides ?? {})).toEqual(['__proto__'])
  })

  it('keeps a cell the user set back to its default', async () => {
    const { service, store } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH, ON_EMAIL] })

    await service.update({ ...SCOPE, changes: [{ ...OFF_PUSH, isEnabled: true }] })

    expect((await store.get('t1', 'u1'))?.overrides).toEqual({
      'comment.created': { email: true, push: true }
    })
  })

  it('takes the later of two changes of one cell', async () => {
    const { service, sink } = build()

    const view = await service.update({
      ...SCOPE,
      changes: [OFF_PUSH, { ...OFF_PUSH, isEnabled: true }]
    })

    expect(view.version).toBeGreaterThan(0)
    expect(enabled(view)).toContain('comment.created:push')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('stores a cell set to its default once, and audits nothing', async () => {
    const { service, store, sink } = build()
    const set = jest.spyOn(store, 'set')

    const first = await service.update({ ...SCOPE, changes: [{ ...OFF_PUSH, isEnabled: true }] })
    const view = await service.update({ ...SCOPE, changes: [{ ...OFF_PUSH, isEnabled: true }] })

    expect(view.version).toBe(first.version)
    expect(set).toHaveBeenCalledTimes(1)
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('refuses to switch off a locked pair and stores none of the call', async () => {
    const { service, store } = build()

    const answer = await answerOf(
      service.update({
        ...SCOPE,
        changes: [OFF_PUSH, { event: 'security.alert', channel: 'email', isEnabled: false }]
      })
    )

    expect(answer).toEqual(
      body('notification.preference_locked', { event: 'security.alert', channel: 'email' })
    )
    expect(await store.get('t1', 'u1')).toBeNull()
  })

  it('accepts a locked pair that is kept on', async () => {
    const { service } = build()

    const view = await service.update({
      ...SCOPE,
      changes: [{ event: 'security.alert', channel: 'email', isEnabled: true }]
    })

    expect(view.version).toBe(0)
  })

  it.each([
    ['input', null],
    ['input', 'u1'],
    ['changes', { ...SCOPE }],
    ['changes', { ...SCOPE, changes: 'all' }],
    ['changes', { ...SCOPE, changes: [] }],
    ['changes', { ...SCOPE, changes: Array.from({ length: 601 }, () => OFF_PUSH) }],
    ['changes', { ...SCOPE, changes: [null] }],
    ['changes', { ...SCOPE, changes: ['off'] }],
    ['changes.event', { ...SCOPE, changes: [{ ...OFF_PUSH, event: 'nope' }] }],
    ['changes.event', { ...SCOPE, changes: [{ ...OFF_PUSH, event: 7 }] }],
    ['changes.channel', { ...SCOPE, changes: [{ ...OFF_PUSH, channel: 'sms' }] }],
    [
      'changes.channel',
      { ...SCOPE, changes: [{ event: 'security.alert', channel: 'in_app', isEnabled: false }] }
    ],
    ['changes.isEnabled', { ...SCOPE, changes: [{ ...OFF_PUSH, isEnabled: 'no' }] }],
    ['expectedVersion', { ...SCOPE, changes: [OFF_PUSH], expectedVersion: -1 }],
    ['expectedVersion', { ...SCOPE, changes: [OFF_PUSH], expectedVersion: 1.5 }],
    ['expectedVersion', { ...SCOPE, changes: [OFF_PUSH], expectedVersion: '0' }]
  ])('refuses a malformed %s and writes nothing', async (field, input) => {
    const { service, store } = build()
    const set = jest.spyOn(store, 'set')

    expect(await answerOf(service.update(input as never))).toEqual(
      body('notification.invalid_query', { field })
    )
    expect(set).not.toHaveBeenCalled()
  })

  it('accepts exactly 600 changes', async () => {
    const { service } = build()

    const view = await service.update({
      ...SCOPE,
      changes: Array.from({ length: 600 }, () => OFF_PUSH)
    })

    expect(enabled(view)).not.toContain('comment.created:push')
  })

  it('validates the scope like every other identifier', async () => {
    const { service } = build()

    expect(
      await answerOf(service.update({ tenantId: ' ', userId: 'u1', changes: [OFF_PUSH] }))
    ).toEqual(body('notification.invalid_scope_identifier'))
    expect(
      await answerOf(service.update({ tenantId: 't1', userId: '', changes: [OFF_PUSH] }))
    ).toEqual(body('notification.invalid_scope_identifier'))
  })

  it('writes on the version the caller saw', async () => {
    const { service } = build()
    const first = await service.update({ ...SCOPE, changes: [OFF_PUSH], expectedVersion: 0 })

    const second = await service.update({
      ...SCOPE,
      changes: [ON_EMAIL],
      expectedVersion: first.version
    })

    expect(second.version).toBe(first.version + 1)
  })

  it('refuses a stale expectedVersion, even for a call that changes nothing', async () => {
    const { service, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()

    expect(
      await answerOf(service.update({ ...SCOPE, changes: [OFF_PUSH], expectedVersion: 0 }))
    ).toEqual(body('notification.preference_conflict'))
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('answers a conflict when another write lands between the read and the write', async () => {
    const { service, store } = build()
    const first = await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    const set = store.set.bind(store)
    const spy = jest.spyOn(store, 'set').mockImplementationOnce(async (...args) => {
      await set('t1', 'u1', { overrides: {}, updatedAt: 1 }, first.version)
      return set(...args)
    })

    const answer = await answerOf(
      service.update({ ...SCOPE, changes: [ON_EMAIL], expectedVersion: first.version })
    )

    expect(answer).toEqual(body('notification.preference_conflict'))
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('reads again after losing a race when no version was expected, keeping both writes', async () => {
    const { service, store } = build()
    const set = store.set.bind(store)
    const other: PreferencesWrite = {
      overrides: { 'comment.created': { in_app: false } },
      updatedAt: 1
    }
    jest.spyOn(store, 'set').mockImplementationOnce(async (...args) => {
      await set('t1', 'u1', other, null)
      return set(...args)
    })

    await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    expect((await store.get('t1', 'u1'))?.overrides).toEqual({
      'comment.created': { push: false, in_app: false }
    })
  })

  it('gives up with a conflict after three retries', async () => {
    const { service, store, sink } = build()
    const set = jest.spyOn(store, 'set').mockResolvedValue(false)

    expect(await answerOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))).toEqual(
      body('notification.preference_conflict')
    )
    expect(set).toHaveBeenCalledTimes(4)
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('keeps the choices of an event removed from the catalogue', async () => {
    const before = build()
    await before.service.update({
      ...SCOPE,
      changes: [{ event: 'security.alert', channel: 'push', isEnabled: false }, OFF_PUSH]
    })
    const after = build({ events: EVENTS.slice(0, 1), store: before.store })

    await after.service.update({ ...SCOPE, changes: [ON_EMAIL] })

    expect((await before.store.get('t1', 'u1'))?.overrides).toEqual({
      'comment.created': { email: true, push: false },
      'security.alert': { push: false }
    })
  })

  it('keeps the same user id apart under two tenants', async () => {
    const { service } = build()

    await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    const other = await service.get({ tenantId: 't2', userId: 'u1' })
    expect(other.version).toBe(0)
    expect(enabled(other)).toContain('comment.created:push')
  })

  it.each([
    [
      'rejects',
      async () => {
        throw new Error('down')
      }
    ],
    ['answers something else', async () => 'OK' as never]
  ])('reports a store whose set %s as unavailable', async (_name, implementation) => {
    const { service, store, sink } = build()
    jest.spyOn(store, 'set').mockImplementation(implementation)

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(error.cause).toBeInstanceOf(Error)
    expect(sink.create).not.toHaveBeenCalled()
  })
})

describe('NotificationPreferencesService audit', () => {
  it('writes one entry per changed channel, naming the events and never the matrix', async () => {
    const { service, sink } = build()

    await service.update({
      ...SCOPE,
      changes: [
        OFF_PUSH,
        ON_EMAIL,
        { event: 'security.alert', channel: 'push', isEnabled: false },
        { event: 'comment.created', channel: 'in_app', isEnabled: false }
      ]
    })

    expect(entries(sink)).toHaveLength(3)
    expect(entries(sink)).toEqual(
      expect.arrayContaining(
        [
          ['email', ['comment.created']],
          ['push', ['comment.created', 'security.alert']],
          ['in_app', ['comment.created']]
        ].map(([channel, events]) =>
          expect.objectContaining({
            tenantId: 't1',
            channel,
            verb: 'preferences_changed',
            recipient: 'u1',
            userId: 'u1',
            providerName: 'memory',
            metadata: { events },
            timestamp: expect.any(Number)
          })
        )
      )
    )
  })

  it('keeps the change and answers the view when a failed audit write is swallowed', async () => {
    const { service, sink } = build()
    sink.create.mockRejectedValue(new Error('audit down'))

    const view = await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    expect(enabled(view)).not.toContain('comment.created:push')
  })

  it('says the change was stored when a failed audit write is not swallowed', async () => {
    const { service, store, sink } = build({ swallowErrors: false })
    const down = new Error('audit down')
    sink.create.mockRejectedValue(down)

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.preference_audit_failed')
    expect((error.cause as Error).message).toBe('audit down')
    expect((await store.get('t1', 'u1'))?.overrides).toEqual({
      'comment.created': { push: false }
    })
  })
})

describe('NotificationPreferencesService.reset', () => {
  it('deletes the row, answers the defaults and audits what changed back', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH, ON_EMAIL] })
    sink.create.mockClear()

    const view = await service.reset(SCOPE)

    expect(await store.get('t1', 'u1')).toBeNull()
    expect(view.version).toBe(0)
    expect(enabled(view)).toContain('comment.created:push')
    expect(enabled(view)).not.toContain('comment.created:email')
    expect(
      entries(sink)
        .map((e) => [e.channel, e.metadata])
        .sort()
    ).toEqual([
      ['email', { events: ['comment.created'] }],
      ['push', { events: ['comment.created'] }]
    ])
  })

  it('writes and audits nothing for a user with no row', async () => {
    const { service, store, sink } = build()
    const remove = jest.spyOn(store, 'delete')

    const view = await service.reset(SCOPE)

    expect(view.version).toBe(0)
    expect(remove).not.toHaveBeenCalled()
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('removes a row that cannot be read, naming every channel and no event', async () => {
    const { service, store, sink } = build()
    jest.spyOn(store, 'get').mockRejectedValueOnce(new Error('not JSON'))
    const remove = jest.spyOn(store, 'delete')

    await service.reset(SCOPE)

    expect(remove).toHaveBeenCalledWith('t1', 'u1')
    expect(entries(sink).map((e) => e.channel)).toEqual(['email', 'push', 'in_app'])
    expect(entries(sink).every((e) => e.metadata === undefined)).toBe(true)
  })

  it('names only the channels some event lists', async () => {
    const { service, store, sink } = build({
      events: [{ key: 'a', channels: ['push'], defaults: {} }]
    })
    jest.spyOn(store, 'get').mockRejectedValueOnce(new Error('not JSON'))

    await service.reset(SCOPE)

    expect(entries(sink).map((e) => e.channel)).toEqual(['push'])
  })

  it('reports a failed delete as unavailable and audits nothing', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    jest.spyOn(store, 'deleteIfVersion').mockRejectedValue(new Error('down'))

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('says the row was removed when the audit write fails and is not swallowed', async () => {
    const { service, store, sink } = build({ swallowErrors: false })
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockRejectedValue(new Error('audit down'))

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.preference_audit_failed')
    expect(await store.get('t1', 'u1')).toBeNull()
  })

  it('passes on an error of the read that is not the store failing', async () => {
    const { service } = build()

    expect(await answerOf(service.reset({ tenantId: 't1', userId: '' }))).toEqual(
      body('notification.invalid_scope_identifier')
    )
    expect(await answerOf(service.reset(null as never))).toEqual(
      body('notification.invalid_query', { field: 'input' })
    )
  })

  it.each(['update', 'reset'] as const)('refuses %s without the preferences option', async (m) => {
    const service = new NotificationPreferencesService(resolveOptions({}), makeSink(), null)

    expect(await answerOf(service[m]({ ...SCOPE, changes: [OFF_PUSH] }))).toEqual(
      body('notification.preferences_not_configured')
    )
  })
})

describe('NotificationPreferencesService writes and the read that answers them', () => {
  it('says the change was stored when the read after the write fails', async () => {
    const { service, store, sink } = build()
    const get = store.get.bind(store)
    jest.spyOn(store, 'get').mockImplementationOnce(get).mockRejectedValue(new Error('down'))

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.preference_stored_not_read')
    expect(error.getStatus()).toBe(500)
    expect((error.cause as Error).message).toBe('down')
    expect(entries(sink).map((e) => e.channel)).toEqual(['push'])
    expect((await get('t1', 'u1'))?.overrides).toEqual({ 'comment.created': { push: false } })
  })

  it('passes on a failure of that read that is not the store failing', async () => {
    const { service, store } = build()
    const get = store.get.bind(store)
    jest
      .spyOn(store, 'get')
      .mockImplementationOnce(get)
      .mockImplementation(async () => {
        Reflect.set(Object.prototype, 'planted', true)
        return null
      })

    try {
      const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

      expect(error.code).not.toBe('notification.preference_stored_not_read')
    } finally {
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
  })

  it('answers an update that changes nothing from the row it has read', async () => {
    const { service, store } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    const get = jest.spyOn(store, 'get')

    const view = await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    expect(view.version).toBeGreaterThan(0)
    expect(enabled(view)).not.toContain('comment.created:push')
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('answers a reset with the defaults without reading again', async () => {
    const { service, store } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    const get = jest.spyOn(store, 'get')

    const view = await service.reset(SCOPE)

    expect(view.version).toBe(0)
    expect(enabled(view)).toContain('comment.created:push')
    expect(get).toHaveBeenCalledTimes(1)
  })
})

describe('NotificationPreferencesService writes under a polluted realm root', () => {
  const plant = (): boolean => Reflect.set(Object.prototype, 'planted', true)

  afterEach(() => {
    Reflect.deleteProperty(Object.prototype, 'planted')
  })

  it('does not take a refusal of the read for an unreadable row', async () => {
    const { service, store } = build()
    const remove = jest.spyOn(store, 'delete')
    jest.spyOn(store, 'get').mockImplementation(async () => {
      plant()
      return null
    })

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.invalid_scope_identifier')
    expect(remove).not.toHaveBeenCalled()
  })

  it('keeps the refusal of an audit write, which is not an audit failure', async () => {
    const { service, sink } = build({ swallowErrors: false })
    sink.create.mockImplementation(async () => {
      plant()
    })

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.invalid_scope_identifier')
  })
})

describe('NotificationPreferencesService failures reported as they are', () => {
  afterEach(() => {
    Reflect.deleteProperty(Object.prototype, 'planted')
    jest.restoreAllMocks()
  })

  it('writes once when a version was expected and the store did not write', async () => {
    const { service, store } = build()
    const set = jest.spyOn(store, 'set').mockResolvedValue(false)

    const error = await rejectionOf(
      service.update({ ...SCOPE, expectedVersion: 0, changes: [OFF_PUSH] })
    )

    expect(error.code).toBe('notification.preference_conflict')
    expect(set).toHaveBeenCalledTimes(1)
  })

  it('says what is wrong with a store that answers no boolean', async () => {
    const { service, store } = build()
    jest.spyOn(store, 'set').mockResolvedValue('yes' as never)

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect((error.cause as Error).message).toBe('The preference store did not say whether it wrote')
  })

  it('warns about a failed audit write it swallows', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { service, sink } = build()
    sink.create.mockRejectedValue(new Error('audit down'))

    await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    expect(JSON.stringify(warn.mock.calls)).toContain('BYMAX_NOTIFICATION_AUDIT_WRITE_FAILED')
  })

  it('keeps the refusal of a realm an audit write changed after it was called', async () => {
    const { service, sink } = build({ swallowErrors: false })
    sink.create.mockImplementation(async () => {
      await null
      Reflect.set(Object.prototype, 'planted', true)
    })

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.invalid_scope_identifier')
  })

  it('keeps the refusal of a realm the read that answers a write changed', async () => {
    const { service, store } = build()
    const get = store.get.bind(store)
    jest
      .spyOn(store, 'get')
      .mockImplementationOnce(get)
      .mockImplementation(async () => {
        await null
        Reflect.set(Object.prototype, 'planted', true)
        return null
      })

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.invalid_scope_identifier')
  })
})

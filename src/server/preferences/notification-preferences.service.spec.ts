/**
 * @fileoverview Holds the reads of `NotificationPreferencesService`: the merge of catalogue and row,
 * when the store is read at all, the parameters it refuses and what a store failure becomes.
 * @layer test
 */

import { NotificationException } from '../errors/notification-exception'
import type { INotificationPreferenceStore } from '../interfaces/notification-preference-store.interface'
import type { NotificationEventDefinition } from '../interfaces/notification-preferences.interface'
import { resolveOptions } from '../config/resolved-options'

import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import { NotificationPreferencesService } from './notification-preferences.service'

const EVENTS: NotificationEventDefinition[] = [
  { key: 'comment.created', channels: ['email', 'in_app'], defaults: { email: false } },
  { key: 'security.alert', channels: ['email', 'push'], defaults: {}, locked: ['email'] },
  { key: 'constructor', channels: ['push'], defaults: {} }
]

const SCOPE = { tenantId: 't1', userId: 'u1' }

const SINK = { name: 'sink', create: jest.fn(async () => undefined) }

const build = (
  store: INotificationPreferenceStore | null = new InMemoryNotificationPreferenceStore()
): NotificationPreferencesService =>
  new NotificationPreferencesService(
    resolveOptions({ preferences: { events: EVENTS, store: store as never } }),
    SINK,
    store
  )

/** A store whose `get` answers `answer`; the writes are never reached by a read. */
const answering = (answer: unknown): INotificationPreferenceStore & { get: jest.Mock } => ({
  name: 'double',
  get: jest.fn(async () => answer as never),
  set: jest.fn(),
  delete: jest.fn()
})

const codeOf = async (pending: Promise<unknown>): Promise<unknown> => {
  const error = await pending.then(
    () => null,
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(NotificationException)
  return (error as NotificationException).getResponse()
}

const body = (code: string, details?: object): object => ({
  error: expect.objectContaining({ code, ...(details ? { details } : {}) })
})

describe('NotificationPreferencesService.describe', () => {
  it('spells out every default: unlisted off, locked on', () => {
    expect(build().describe()).toEqual({
      events: [
        {
          key: 'comment.created',
          channels: ['email', 'in_app'],
          defaults: { email: false, push: false, in_app: true },
          locked: []
        },
        {
          key: 'security.alert',
          channels: ['email', 'push'],
          defaults: { email: true, push: true, in_app: false },
          locked: ['email']
        },
        {
          key: 'constructor',
          channels: ['push'],
          defaults: { email: false, push: true, in_app: false },
          locked: []
        }
      ]
    })
  })

  it('answers a copy: a caller cannot change the catalogue through it', () => {
    const service = build()
    service.describe().events[0]?.channels.push('push')

    expect(service.describe().events[0]?.channels).toEqual(['email', 'in_app'])
  })
})

describe('NotificationPreferencesService without the preferences option', () => {
  const unconfigured = (store: INotificationPreferenceStore | null) =>
    new NotificationPreferencesService(resolveOptions({}), SINK, store)

  it.each([
    ['no store', null],
    ['a store and no catalogue', answering(null)]
  ])('refuses every call with %s', async (_label, store) => {
    const service = unconfigured(store)
    const refused = body('notification.preferences_not_configured')

    expect(() => service.describe()).toThrow(NotificationException)
    await expect(codeOf(service.get(SCOPE))).resolves.toEqual(refused)
    await expect(
      codeOf(service.isAllowed({ ...SCOPE, event: 'comment.created', channel: 'email' }))
    ).resolves.toEqual(refused)
    await expect(codeOf(service.resolve({ ...SCOPE, event: 'comment.created' }))).resolves.toEqual(
      refused
    )
  })

  it('refuses a catalogue with no store', () => {
    const service = new NotificationPreferencesService(
      resolveOptions({ preferences: { events: EVENTS, store: {} as never } }),
      SINK
    )

    expect(() => service.describe()).toThrow(NotificationException)
  })
})

describe('NotificationPreferencesService reads', () => {
  it('answers the defaults and version 0 for a user with no row', async () => {
    const view = await build().get(SCOPE)

    expect(view.version).toBe(0)
    expect(view.events[0]).toEqual({
      key: 'comment.created',
      channels: {
        email: { isEnabled: false, isLocked: false, isAvailable: true },
        push: { isEnabled: false, isLocked: false, isAvailable: false },
        in_app: { isEnabled: true, isLocked: false, isAvailable: true }
      }
    })
    expect(view.events[1]?.channels.email).toEqual({
      isEnabled: true,
      isLocked: true,
      isAvailable: true
    })
  })

  it('applies the overrides over the defaults, never over a locked or unlisted pair', async () => {
    const store = new InMemoryNotificationPreferenceStore()
    await store.set(
      't1',
      'u1',
      {
        overrides: {
          'comment.created': { email: true, push: true, in_app: false },
          'security.alert': { email: false, push: false },
          'gone.event': { email: false }
        },
        updatedAt: 1
      },
      null
    )
    const service = build(store)

    const view = await service.get(SCOPE)

    expect(view.version).toBeGreaterThan(0)
    expect(view.events.map((event) => event.key)).toEqual(EVENTS.map((event) => event.key))
    await expect(service.resolve({ ...SCOPE, event: 'comment.created' })).resolves.toEqual({
      email: true,
      push: false,
      in_app: false
    })
    await expect(service.resolve({ ...SCOPE, event: 'security.alert' })).resolves.toEqual({
      email: true,
      push: false,
      in_app: false
    })
  })

  it('takes an event key that names a member of Object.prototype', async () => {
    const service = build(answering({ version: 3, overrides: {}, updatedAt: 1 }))

    await expect(service.resolve({ ...SCOPE, event: 'constructor' })).resolves.toEqual({
      email: false,
      push: true,
      in_app: false
    })
  })

  it.each([
    ['a locked channel', 'security.alert', 'email', true],
    ['a channel the event does not list', 'security.alert', 'in_app', false]
  ] as const)('answers %s without reading the store', async (_label, event, channel, expected) => {
    const store = answering(null)

    await expect(build(store).isAllowed({ ...SCOPE, event, channel })).resolves.toBe(expected)
    expect(store.get).not.toHaveBeenCalled()
  })

  it('keeps the default of a channel the row does not hold for an event it does', async () => {
    const service = build(
      answering({ version: 1, overrides: { 'comment.created': { email: true } }, updatedAt: 1 })
    )

    await expect(service.resolve({ ...SCOPE, event: 'comment.created' })).resolves.toEqual({
      email: true,
      push: false,
      in_app: true
    })
  })

  it('does not read the store for a resolve no channel of which depends on the row', async () => {
    const store = answering(null)
    const service = new NotificationPreferencesService(
      resolveOptions({
        preferences: {
          store,
          events: [{ key: 'a', channels: ['email'], defaults: {}, locked: ['email'] }]
        }
      }),
      SINK,
      store
    )

    await expect(service.resolve({ ...SCOPE, event: 'a' })).resolves.toEqual({
      email: true,
      push: false,
      in_app: false
    })
    expect(store.get).not.toHaveBeenCalled()
  })

  it('reads the store once for resolve, with the scope it was given', async () => {
    const store = answering(null)

    await build(store).resolve({ ...SCOPE, event: 'security.alert' })

    expect(store.get.mock.calls).toEqual([['t1', 'u1']])
  })
})

describe('NotificationPreferencesService parameters', () => {
  const invalid = (field: string): object => body('notification.invalid_query', { field })

  it.each([
    ['an unknown event', { event: 'nope', channel: 'email' }, 'event'],
    ['an event that is not a string', { event: 7, channel: 'email' }, 'event'],
    ['an unknown channel', { event: 'comment.created', channel: 'sms' }, 'channel']
  ])('refuses %s without echoing it or reading', async (_label, input, field) => {
    const store = answering(null)

    await expect(codeOf(build(store).isAllowed({ ...SCOPE, ...input } as never))).resolves.toEqual(
      invalid(field)
    )
    expect(store.get).not.toHaveBeenCalled()
  })

  it.each([null, undefined, 'u1'])('refuses %p as the input', async (input) => {
    await expect(codeOf(build().get(input as never))).resolves.toEqual(invalid('input'))
  })

  it.each([
    ['tenantId', { tenantId: ' ', userId: 'u1' }],
    ['userId', { tenantId: 't1', userId: '' }],
    ['userId', { tenantId: 't1' }]
  ])('refuses a %s that identifies nobody', async (label, scope) => {
    const error = await build()
      .get(scope as never)
      .then(
        () => null,
        (reason: NotificationException) => reason
      )

    expect(JSON.stringify(error?.getResponse())).toContain('notification.invalid_scope_identifier')
    expect(JSON.stringify(error?.getResponse())).toContain(label)
  })

  it('names itself as the boundary that refused the scope', async () => {
    await expect(codeOf(build().get({ tenantId: ' ', userId: 'u1' }))).resolves.toEqual(
      body('notification.invalid_scope_identifier', {
        boundary: 'NotificationPreferencesService',
        parameter: 'tenantId',
        reason: 'empty or whitespace-only'
      })
    )
  })
})

describe('NotificationPreferencesService store failures', () => {
  const unavailable = body('notification.preference_store_unavailable', { providerName: 'double' })
  const ask = { ...SCOPE, event: 'comment.created', channel: 'email' } as const

  it('turns a rejection into preference_store_unavailable with the cause', async () => {
    const cause = new Error('down')
    const store = answering(null)
    store.get.mockRejectedValue(cause)

    const error = await build(store)
      .isAllowed(ask)
      .then(
        () => null,
        (reason: NotificationException) => reason
      )

    expect(error?.getResponse()).toEqual(unavailable)
    expect((error?.cause as Error).message).toBe(cause.message)
  })

  it('turns a synchronous throw into preference_store_unavailable', async () => {
    const store = answering(null)
    store.get.mockImplementation(() => {
      throw new Error('boom')
    })

    await expect(codeOf(build(store).get(SCOPE))).resolves.toEqual(unavailable)
  })

  it('reports a library error of the store as the store being unavailable', async () => {
    const store = answering(null)
    store.get.mockRejectedValue(new NotificationException('OTP_STORAGE_FAILED'))

    await expect(codeOf(build(store).isAllowed(ask))).resolves.toEqual(unavailable)
  })

  it('keeps the realm refusal when the store leaves Object.prototype polluted', async () => {
    const store = answering(null)
    store.get.mockImplementation(async () => {
      Reflect.set(Object.prototype, 'planted', true)
      throw new Error('down')
    })

    try {
      await expect(codeOf(build(store).isAllowed(ask))).resolves.toEqual(
        body('notification.invalid_scope_identifier')
      )
    } finally {
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
  })

  it.each([
    ['nothing', undefined],
    ['a string', 'row'],
    ['no version', { overrides: {} }],
    ['version 0', { version: 0, overrides: {} }],
    ['a fractional version', { version: 1.5, overrides: {} }],
    ['a textual version', { version: '1', overrides: {} }],
    ['no overrides', { version: 1 }],
    ['null overrides', { version: 1, overrides: null }],
    ['textual overrides', { version: 1, overrides: 'none' }],
    ['overrides as a list', { version: 1, overrides: [] }],
    ['a null event', { version: 1, overrides: { 'comment.created': null } }],
    ['a textual event', { version: 1, overrides: { 'comment.created': 'off' } }],
    ['a textual cell', { version: 1, overrides: { 'comment.created': { email: 'false' } } }],
    ['a null cell', { version: 1, overrides: { 'comment.created': { email: null } } }],
    ['overrides as a Map', { version: 1, overrides: new Map() }],
    ['overrides as a date', { version: 1, overrides: new Date(0) }],
    ['an event as a list', { version: 1, overrides: { 'comment.created': ['email'] } }],
    ['an event as a Map', { version: 1, overrides: { 'comment.created': new Map() } }],
    ['an event as a date', { version: 1, overrides: { 'comment.created': new Date(0) } }]
  ])('refuses a row with %s rather than answering a default', async (_label, answer) => {
    const error = await build(answering(answer))
      .isAllowed(ask)
      .then(
        () => null,
        (reason: NotificationException) => reason
      )

    expect(error?.getResponse()).toEqual(unavailable)
    expect((error?.cause as Error).message).toBe(
      'The preference store answered something that is not a row'
    )
  })

  it.each([
    ['a locked channel', 'security.alert', 'email', true],
    ['a channel the event does not list', 'comment.created', 'push', false]
  ] as const)('does not read what a row holds for %s', async (_label, event, channel, allowed) => {
    const cells = { [channel]: 'kept' }
    const store = answering({ version: 1, overrides: { [event]: cells }, updatedAt: 1 })

    await expect(build(store).isAllowed({ ...SCOPE, event, channel })).resolves.toBe(allowed)
    await expect(build(store).get(SCOPE)).resolves.toMatchObject({ version: 1 })
  })

  const lazy = (name: string, holder: object): object =>
    Object.defineProperty(holder, name, {
      enumerable: true,
      get: () => {
        throw new Error('lazy load failed')
      }
    })

  it.each([
    ['the version', lazy('version', { overrides: {} })],
    ['the overrides', lazy('overrides', { version: 1 })],
    ['an event', { version: 1, overrides: lazy('comment.created', {}) }],
    ['a channel', { version: 1, overrides: { 'comment.created': lazy('email', {}) } }]
  ])('reports a row whose %s cannot be read as unavailable', async (_label, answer) => {
    await expect(codeOf(build(answering(answer)).isAllowed(ask))).resolves.toEqual(unavailable)
  })

  it('reads each event of the answered row once', async () => {
    const read = jest.fn(() => ({ email: true, in_app: false }))
    const overrides = Object.defineProperty({}, 'comment.created', { get: read })

    await expect(
      build(answering({ version: 1, overrides })).resolve({ ...SCOPE, event: 'comment.created' })
    ).resolves.toEqual({ email: true, push: false, in_app: false })
    expect(read).toHaveBeenCalledTimes(1)
  })

  const plant = (): boolean => Reflect.set(Object.prototype, 'planted', true)
  const pollutedBy = (label: string, get: () => Promise<never>): [string, () => Promise<never>] => [
    label,
    get
  ]

  it.each([
    pollutedBy('rejects after an await', async () => {
      await Promise.resolve()
      plant()
      throw new Error('down')
    }),
    pollutedBy('answers after an await', async () => {
      await Promise.resolve()
      plant()
      return null as never
    }),
    pollutedBy('answers a row whose getter pollutes', async () => {
      return Object.defineProperty({ overrides: {} }, 'version', {
        get: () => (plant(), 1)
      }) as never
    }),
    pollutedBy('answers a row whose getter pollutes and throws', async () => {
      return Object.defineProperty({ overrides: {} }, 'version', {
        get: () => {
          plant()
          throw new Error('lazy load failed')
        }
      }) as never
    })
  ])('keeps the realm refusal when the store %s', async (_label, get) => {
    const store = answering(null)
    store.get.mockImplementation(get)

    try {
      await expect(codeOf(build(store).isAllowed(ask))).resolves.toEqual(
        body('notification.invalid_scope_identifier')
      )
    } finally {
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
  })

  it('rejects resolve as a whole when a channel needs the store', async () => {
    const store = answering(null)
    store.get.mockRejectedValue(new Error('down'))

    await expect(
      codeOf(build(store).resolve({ ...SCOPE, event: 'security.alert' }))
    ).resolves.toEqual(unavailable)
  })
})

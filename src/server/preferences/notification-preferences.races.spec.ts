/**
 * @fileoverview Holds the audit trail of `NotificationPreferencesService` where the store write and
 * the audit entry are two operations: a `reset` that races an `update`, and a write the store
 * applied whose reply was lost.
 * @layer test
 */

import { NotificationException } from '../errors/notification-exception'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import type {
  INotificationPreferenceStore,
  PreferencesWrite
} from '../interfaces/notification-preference-store.interface'
import type {
  NotificationEventDefinition,
  PreferenceChange
} from '../interfaces/notification-preferences.interface'
import { resolveOptions } from '../config/resolved-options'

import { InMemoryNotificationPreferenceStore } from './in-memory-preference.store'
import { NotificationPreferencesService } from './notification-preferences.service'

const EVENTS: NotificationEventDefinition[] = [
  { key: 'comment.created', channels: ['email', 'push', 'in_app'], defaults: { email: false } }
]

const SCOPE = { tenantId: 't1', userId: 'u1' }

const OFF_PUSH: PreferenceChange = { event: 'comment.created', channel: 'push', isEnabled: false }
const OFF_IN_APP: PreferenceChange = {
  event: 'comment.created',
  channel: 'in_app',
  isEnabled: false
}

type Sink = { name: string; create: jest.Mock<Promise<void>, [NotificationLogEntry]> }

/** A store that has the conditional delete the port makes optional. */
type ConditionalStore = INotificationPreferenceStore &
  Required<Pick<INotificationPreferenceStore, 'deleteIfVersion'>>

interface Built<Store> {
  service: NotificationPreferencesService
  store: Store
  sink: Sink
}

function assemble<Store extends INotificationPreferenceStore>(store: Store): Built<Store> {
  const sink: Sink = {
    name: 'sink',
    create: jest.fn(async (_entry: NotificationLogEntry): Promise<void> => undefined)
  }
  const resolved = resolveOptions({
    preferences: { events: EVENTS, store },
    audit: { repository: sink, swallowErrors: false }
  })
  return { service: new NotificationPreferencesService(resolved, sink, store), store, sink }
}

/** The reference store, which implements the conditional delete. */
function build(): Built<ConditionalStore> {
  return assemble(new InMemoryNotificationPreferenceStore())
}

/** The reference store with only the three operations every store has. */
function buildPlain(): Built<INotificationPreferenceStore> {
  const inner = new InMemoryNotificationPreferenceStore()
  return assemble({
    name: 'memory',
    get: (tenantId, userId) => inner.get(tenantId, userId),
    set: (tenantId, userId, value, expected) => inner.set(tenantId, userId, value, expected),
    delete: (tenantId, userId) => inner.delete(tenantId, userId)
  })
}

const rejectionOf = async (pending: Promise<unknown>): Promise<NotificationException> => {
  const error = await pending.then(
    () => null,
    (reason: unknown) => reason
  )
  expect(error).toBeInstanceOf(NotificationException)
  return error as NotificationException
}

/** What the entries name, by channel. */
const audited = (sink: Sink): Array<[string | undefined, unknown]> =>
  sink.create.mock.calls
    .map(([entry]): [string | undefined, unknown] => [entry.channel, entry.metadata])
    .sort()

const OTHER: PreferencesWrite = {
  overrides: { 'comment.created': { in_app: false } },
  updatedAt: 1
}

describe('NotificationPreferencesService.reset racing an update', () => {
  /** Lands `OTHER` over the row the reset has just read, once. */
  const raced = (store: INotificationPreferenceStore): jest.SpyInstance => {
    const get = store.get.bind(store)
    const set = store.set.bind(store)
    return jest.spyOn(store, 'get').mockImplementationOnce(async (...args) => {
      const row = await get(...args)
      await set(SCOPE.tenantId, SCOPE.userId, OTHER, row?.version ?? null)
      return row
    })
  }

  it('audits the cells of the row it removed, which is the one the racing update wrote', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    raced(store)

    await service.reset(SCOPE)

    expect(await store.get('t1', 'u1')).toBeNull()
    expect(audited(sink)).toEqual([['in_app', { events: ['comment.created'] }]])
  })

  it('removes the row under the version it read, and no other', async () => {
    const { service, store } = build()
    const { version } = await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    const remove = jest.spyOn(store, 'deleteIfVersion')
    const unconditional = jest.spyOn(store, 'delete')

    await service.reset(SCOPE)

    expect(remove).toHaveBeenCalledWith('t1', 'u1', version)
    expect(unconditional).not.toHaveBeenCalled()
  })

  it('answers the defaults and audits nothing when the row went before the second read', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    const get = store.get.bind(store)
    jest.spyOn(store, 'get').mockImplementationOnce(async (...args) => {
      const row = await get(...args)
      await store.delete('t1', 'u1')
      return row
    })

    const view = await service.reset(SCOPE)

    expect(view.version).toBe(0)
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('gives up with a conflict when every attempt loses, and keeps the row', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    const remove = jest.spyOn(store, 'deleteIfVersion').mockResolvedValue(false)

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.preference_conflict')
    expect(remove).toHaveBeenCalledTimes(4)
    expect(await store.get('t1', 'u1')).not.toBeNull()
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('reports a failed conditional delete as unavailable and audits nothing', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    jest.spyOn(store, 'deleteIfVersion').mockRejectedValue(new Error('down'))

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('says what is wrong with a store whose conditional delete answers no boolean', async () => {
    const { service, store } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    jest.spyOn(store, 'deleteIfVersion').mockResolvedValue('yes' as never)

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect((error.cause as Error).message).toBe(
      'The preference store did not say whether it deleted'
    )
  })

  it('reports a failed unconditional delete as unavailable and audits nothing', async () => {
    const { service, store, sink } = buildPlain()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    jest.spyOn(store, 'delete').mockRejectedValue(new Error('down'))

    const error = await rejectionOf(service.reset(SCOPE))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('deletes without a condition when the store has none, and audits the row it read', async () => {
    const { service, store, sink } = buildPlain()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    raced(store)

    await service.reset(SCOPE)

    expect(await store.get('t1', 'u1')).toBeNull()
    expect(audited(sink)).toEqual([['push', { events: ['comment.created'] }]])
  })
})

describe('NotificationPreferencesService.update when the reply of the store is lost', () => {
  /** The store applies the write, and the reply never comes. */
  const lostReply = (store: INotificationPreferenceStore): jest.SpyInstance => {
    const set = store.set.bind(store)
    return jest.spyOn(store, 'set').mockImplementationOnce(async (...args) => {
      await set(...args)
      throw new Error('connection reset')
    })
  }

  it('audits a change the store applied, and answers the view that holds it', async () => {
    const { service, store, sink } = build()
    const first = await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    lostReply(store)

    const view = await service.update({ ...SCOPE, changes: [OFF_IN_APP] })

    expect(view.version).toBe(first.version + 1)
    expect(audited(sink)).toEqual([['in_app', { events: ['comment.created'] }]])
  })

  it('audits a row the store created, whose version only the store knows', async () => {
    const { service, store, sink } = build()
    lostReply(store)

    const view = await service.update({ ...SCOPE, changes: [OFF_PUSH] })

    expect(view.version).toBeGreaterThan(0)
    expect(audited(sink)).toEqual([['push', { events: ['comment.created'] }]])
  })

  it('does not take the lost reply for a conflict when a version was expected', async () => {
    const { service, store, sink } = build()
    const first = await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    lostReply(store)

    const view = await service.update({
      ...SCOPE,
      changes: [OFF_IN_APP],
      expectedVersion: first.version
    })

    expect(view.version).toBe(first.version + 1)
    expect(audited(sink)).toEqual([['in_app', { events: ['comment.created'] }]])
  })

  it('reports the failure, and audits nothing, when the store did not apply the write', async () => {
    const { service, store, sink } = build()
    jest.spyOn(store, 'set').mockRejectedValueOnce(new Error('connection reset'))

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect((error.cause as Error).message).toBe('connection reset')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('reports the failure when a row it did not create holds the same overrides', async () => {
    const { service, store, sink } = build()
    const set = store.set.bind(store)
    jest.spyOn(store, 'set').mockImplementationOnce(async () => {
      await set(
        't1',
        'u1',
        { overrides: { 'comment.created': { push: false } }, updatedAt: 1 },
        null
      )
      throw new Error('connection reset')
    })

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('reports the failure when the row it reloads is another writer’s', async () => {
    const { service, store, sink } = build()
    const first = await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    const set = store.set.bind(store)
    jest.spyOn(store, 'set').mockImplementationOnce(async () => {
      await set('t1', 'u1', OTHER, first.version)
      throw new Error('connection reset')
    })

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_IN_APP] }))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(sink.create).not.toHaveBeenCalled()
  })

  it('reports the failure when the row holds the cells but a later version', async () => {
    const { service, store, sink } = build()
    const first = await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    const set = store.set.bind(store)
    const wanted: PreferencesWrite = {
      overrides: { 'comment.created': { push: false, in_app: false } },
      updatedAt: 1
    }
    jest.spyOn(store, 'set').mockImplementationOnce(async () => {
      await set('t1', 'u1', wanted, first.version)
      await set('t1', 'u1', wanted, first.version + 1)
      throw new Error('connection reset')
    })

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_IN_APP] }))

    expect(error.code).toBe('notification.preference_store_unavailable')
    expect(sink.create).not.toHaveBeenCalled()
  })

  describe('when a competing writer holds the stamp this write gives', () => {
    /** Every stamp the service writes is `1`, as a competing writer's can be. */
    const sameStamp = (): jest.SpyInstance => jest.spyOn(Date, 'now').mockReturnValue(1)

    /** The store takes a competing row in the place of the write, and the reply never comes. */
    const lostReplyOf = (
      store: INotificationPreferenceStore,
      overrides: PreferencesWrite['overrides'],
      expectedVersions: Array<number | null>
    ): jest.SpyInstance => {
      const set = store.set.bind(store)
      return jest.spyOn(store, 'set').mockImplementationOnce(async () => {
        for (const expected of expectedVersions) {
          await set('t1', 'u1', { overrides, updatedAt: 1 }, expected)
        }
        throw new Error('connection reset')
      })
    }

    const failsUnapplied = async (
      built: Built<INotificationPreferenceStore>,
      changes: PreferenceChange[]
    ): Promise<void> => {
      const error = await rejectionOf(built.service.update({ ...SCOPE, changes }))

      expect(error.code).toBe('notification.preference_store_unavailable')
      expect(built.sink.create).not.toHaveBeenCalled()
    }

    it('reports the failure when the row holds the cells and the stamp but a later version', async () => {
      sameStamp()
      const built = build()
      const first = await built.service.update({ ...SCOPE, changes: [OFF_PUSH] })
      built.sink.create.mockClear()
      lostReplyOf(built.store, { 'comment.created': { push: false, in_app: false } }, [
        first.version,
        first.version + 1
      ])

      await failsUnapplied(built, [OFF_IN_APP])
    })

    it('reports the failure when the row holds more events than the write', async () => {
      sameStamp()
      const built = build()
      lostReplyOf(
        built.store,
        { 'comment.created': { push: false }, 'other.event': { email: true } },
        [null]
      )

      await failsUnapplied(built, [OFF_PUSH])
    })

    it('reports the failure when the row holds an event the write does not carry', async () => {
      sameStamp()
      const built = build()
      await built.store.set(
        't1',
        'u1',
        { overrides: { 'other.event': { email: true } }, updatedAt: 0 },
        null
      )
      const held = (await built.store.get('t1', 'u1'))?.version as number
      lostReplyOf(
        built.store,
        { 'comment.created': { push: false }, 'third.event': { email: true } },
        [held]
      )

      await failsUnapplied(built, [OFF_PUSH])
    })

    it('reports the failure when one of two events holds another choice', async () => {
      sameStamp()
      const built = build()
      await built.store.set(
        't1',
        'u1',
        { overrides: { 'other.event': { email: true } }, updatedAt: 0 },
        null
      )
      const held = (await built.store.get('t1', 'u1'))?.version as number
      lostReplyOf(
        built.store,
        { 'comment.created': { push: false }, 'other.event': { email: false } },
        [held]
      )

      await failsUnapplied(built, [OFF_PUSH])
    })

    it('reports the failure when the event holds more channels than the write', async () => {
      sameStamp()
      const built = build()
      lostReplyOf(built.store, { 'comment.created': { push: false, in_app: false } }, [null])

      await failsUnapplied(built, [OFF_PUSH])
    })

    it('reports the failure when one of two channels holds another choice', async () => {
      sameStamp()
      const built = build()
      lostReplyOf(built.store, { 'comment.created': { push: false, in_app: true } }, [null])

      await failsUnapplied(built, [OFF_PUSH, OFF_IN_APP])
    })
  })

  it('reports the first failure when the reload fails too', async () => {
    const { service, store, sink } = build()
    await service.update({ ...SCOPE, changes: [OFF_PUSH] })
    sink.create.mockClear()
    jest.spyOn(store, 'set').mockRejectedValueOnce(new Error('connection reset'))
    const get = store.get.bind(store)
    jest
      .spyOn(store, 'get')
      .mockImplementationOnce(get)
      .mockRejectedValueOnce(new Error('still down'))

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_IN_APP] }))

    expect((error.cause as Error).message).toBe('connection reset')
    expect(sink.create).not.toHaveBeenCalled()
  })

  describe('when the reload of a failed write cannot be read', () => {
    const unreadable = {
      get version(): number {
        throw new Error('getter failed')
      }
    }

    it.each([
      ['a number', 42],
      ['a text', 'row'],
      ['a list', []],
      ['a row of the wrong shape', { version: 'one', overrides: null, updatedAt: 'now' }],
      ['an answer whose getter throws', unreadable]
    ])('reports the failed write when the store answers %s', async (_name, answer) => {
      const { service, store, sink } = build()
      jest.spyOn(store, 'set').mockRejectedValueOnce(new Error('connection reset'))
      const get = store.get.bind(store)
      jest
        .spyOn(store, 'get')
        .mockImplementationOnce(get)
        .mockImplementationOnce(async () => answer as never)
      sink.create.mockClear()

      const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_IN_APP] }))

      expect(error.code).toBe('notification.preference_store_unavailable')
      expect((error.cause as Error).message).toBe('connection reset')
      expect(sink.create).not.toHaveBeenCalled()
    })
  })

  it('does not take a refusal of the reload for the store failing', async () => {
    const { service, store } = build()
    jest.spyOn(store, 'set').mockRejectedValueOnce(new Error('connection reset'))
    const get = store.get.bind(store)
    jest
      .spyOn(store, 'get')
      .mockImplementationOnce(get)
      .mockImplementationOnce(async () => {
        Reflect.set(Object.prototype, 'planted', true)
        return null
      })

    try {
      const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

      expect(error.code).toBe('notification.invalid_scope_identifier')
    } finally {
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
  })

  it('still reports a failed audit of the change it found stored', async () => {
    const { service, store, sink } = build()
    lostReply(store)
    sink.create.mockRejectedValue(new Error('log down'))

    const error = await rejectionOf(service.update({ ...SCOPE, changes: [OFF_PUSH] }))

    expect(error.code).toBe('notification.preference_audit_failed')
  })
})

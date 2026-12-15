/**
 * @fileoverview `InboxService` writes: publishing, marking read, what is audited and announced, and
 * what each failure leaves behind.
 * @layer test
 */

import { Logger } from '@nestjs/common'

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { NotificationException } from '../errors/notification-exception'
import type { InboxAnnouncement } from '../interfaces/inbox-announcer.interface'
import type { IInboxStore } from '../interfaces/inbox-store.interface'
import type { InboxPublishInput } from '../interfaces/inbox.interface'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type { NotificationPreferencesService } from '../preferences/notification-preferences.service'
import { InMemoryInboxStore } from './in-memory-inbox.store'
import { InboxService } from './inbox.service'

const NOW = 1_000_000_000_000
const SCOPE = { tenantId: 't', userId: 'u' }
const INPUT: InboxPublishInput = {
  ...SCOPE,
  type: 'order.shipped',
  title: 'secret-title',
  body: 'secret-body',
  target: { kind: 'route', path: '/secret-path' }
}

let entries: NotificationLogEntry[]
let events: InboxAnnouncement[]
let store: InMemoryInboxStore
let warn: jest.SpyInstance

interface Setup {
  over?: IInboxStore
  swallowErrors?: boolean
  auditFails?: boolean
  /** Called with each entry written; `true` makes that write fail. */
  onCreate?: () => boolean
  announce?: ((event: InboxAnnouncement) => void | Promise<void>) | null
  preferences?: { isAllowed: jest.Mock }
}

function serviceWith(setup: Setup = {}): InboxService {
  const options = {
    inbox: { maxItemsPerUser: 10, retentionSeconds: 60 },
    ...(setup.preferences ? { preferences: {} } : {}),
    audit: {
      swallowErrors: setup.swallowErrors ?? true,
      maskRecipient: (value: string) => `masked:${value}`
    }
  } as unknown as ResolvedNotificationOptions
  const repository: INotificationLogRepository = {
    name: 'repo',
    create: async (entry) => {
      if (setup.auditFails === true || setup.onCreate?.() === true) {
        throw new Error('database down')
      }
      entries.push(entry)
    }
  }
  const announcer =
    setup.announce === null
      ? null
      : {
          announce:
            setup.announce ??
            ((event: InboxAnnouncement): void => {
              events.push(event)
            })
        }
  return new InboxService(
    options,
    setup.over ?? store,
    repository,
    announcer,
    setup.preferences as unknown as NotificationPreferencesService
  )
}

/** The memory store with some methods replaced. */
function storeWith(over: Partial<IInboxStore>): IInboxStore {
  return {
    name: 'memory',
    append: store.append.bind(store),
    list: store.list.bind(store),
    countUnread: store.countUnread.bind(store),
    markRead: store.markRead.bind(store),
    markAllRead: store.markAllRead.bind(store),
    ...over
  }
}

const down = (): Promise<never> => Promise.reject(new Error('store down'))

/** The code and details a call was refused with, or `null` when it was not. */
const refusal = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => null,
    (reason: NotificationException) => (reason.getResponse() as { error: object }).error
  )

async function publishId(service: InboxService): Promise<string> {
  return (await service.publish(INPUT)).id as string
}

beforeEach(() => {
  entries = []
  events = []
  store = new InMemoryInboxStore()
  jest.spyOn(Date, 'now').mockReturnValue(NOW)
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('InboxService.publish', () => {
  it('stores the item, audits it without its text and announces it with the count', async () => {
    const service = serviceWith()

    const result = await service.publish(INPUT)

    const id = result.id as string
    const item = {
      id,
      type: INPUT.type,
      title: INPUT.title,
      body: INPUT.body,
      target: INPUT.target,
      createdAt: NOW,
      readAt: null
    }
    expect(result).toEqual({ id, isSkipped: false })
    expect((await service.list(SCOPE)).items).toEqual([item])
    const entry = {
      timestamp: NOW,
      tenantId: 't',
      channel: 'in_app',
      verb: 'inbox_published',
      purpose: 'order.shipped',
      recipient: 'masked:u',
      userId: 'u',
      providerName: 'memory',
      metadata: { itemId: id }
    }
    expect(entries).toEqual([
      { ...entry, outcome: 'requested' },
      { ...entry, outcome: 'succeeded' }
    ])
    expect(JSON.stringify(entries)).not.toContain('secret')
    expect(events).toHaveLength(1)
    expect({ ...events[0] }).toEqual({ ...SCOPE, kind: 'created', item, unread: 1 })
  })

  it('does not hand the announcer the object the store was given', async () => {
    const appended: unknown[] = []
    const service = serviceWith({
      over: storeWith({ append: async (item) => void appended.push(item) })
    })

    await service.publish(INPUT)

    expect(events[0]?.item).not.toBe(appended[0])
    expect(events[0]?.item?.target).not.toBe((appended[0] as { target: object }).target)
    expect(events[0]?.item).not.toHaveProperty('tenantId')
  })

  it('passes the bounds of the option to the store', async () => {
    const append = jest.fn(async () => undefined)

    await serviceWith({ over: storeWith({ append }) }).publish(INPUT)

    expect(append).toHaveBeenCalledWith(expect.anything(), 10, 60)
  })

  it('works without an announcer and counts nothing for it', async () => {
    const countUnread = jest.fn(async () => 0)
    const service = serviceWith({ over: storeWith({ countUnread }), announce: null })

    await expect(service.publish(INPUT)).resolves.toMatchObject({ isSkipped: false })
    expect(countUnread).not.toHaveBeenCalled()
    expect(service.describeConfig().hasAnnouncer).toBe(false)
    expect(serviceWith().describeConfig().hasAnnouncer).toBe(true)
  })

  it('refuses what identifies nobody or is not valid, and stores nothing', async () => {
    const service = serviceWith()

    await expect(refusal(service.publish({ ...INPUT, userId: ' ' }))).resolves.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
    await expect(refusal(service.publish({ ...INPUT, title: '' }))).resolves.toMatchObject({
      code: 'notification.inbox_invalid_item'
    })
    await expect(refusal(service.publish(null as never))).resolves.toMatchObject({
      code: 'notification.invalid_query'
    })
    expect((await service.list(SCOPE)).items).toEqual([])
    expect(entries).toEqual([])
    expect(events).toEqual([])
  })

  it('records the failure and announces nothing when the store fails', async () => {
    const service = serviceWith({ over: storeWith({ append: down }) })

    await expect(refusal(service.publish(INPUT))).resolves.toEqual(
      expect.objectContaining({
        code: 'notification.inbox_store_unavailable',
        details: { providerName: 'memory' }
      })
    )
    expect(entries.map((entry) => entry.outcome)).toEqual(['requested', 'failed'])
    expect(events).toEqual([])
  })

  it('resolves and logs when the count cannot be read after the append', async () => {
    const service = serviceWith({ over: storeWith({ countUnread: down }) })

    await expect(service.publish(INPUT)).resolves.toMatchObject({ isSkipped: false })
    expect(events).toEqual([])
    expect(entries).toHaveLength(2)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'NOTIFICATION_INBOX_ANNOUNCE_FAILED' })
    )
  })

  it.each([true, false])(
    'refuses and stores nothing when the requested entry cannot be written (swallowErrors %s)',
    async (swallowErrors) => {
      const service = serviceWith({ auditFails: true, swallowErrors })
      const append = jest.spyOn(store, 'append')

      await expect(refusal(service.publish(INPUT))).resolves.toEqual(
        expect.objectContaining({ code: 'notification.audit_failed' })
      )
      expect(append).not.toHaveBeenCalled()
      expect((await service.countUnread(SCOPE)).unread).toBe(0)
      expect(events).toEqual([])
    }
  )

  it('writes the requested entry before the store is written', async () => {
    const seen: string[][] = []
    const service = serviceWith({
      over: storeWith({
        append: async () => void seen.push(entries.map((entry) => String(entry.outcome)))
      })
    })

    await service.publish(INPUT)

    expect(seen).toEqual([['requested']])
  })

  it('succeeds and warns when the outcome entry is lost', async () => {
    let calls = 0
    const service = serviceWith({ onCreate: () => (calls += 1) > 1 })

    await expect(service.publish(INPUT)).resolves.toMatchObject({ isSkipped: false })
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'NOTIFICATION_AUDIT_WRITE_FAILED' })
    )
    expect(events).toHaveLength(1)
  })

  it('never puts the cause of the audit failure in the refusal', async () => {
    const service = serviceWith({ auditFails: true })

    const refused = JSON.stringify(await refusal(service.publish(INPUT)))

    expect(refused).not.toContain('database down')
    expect(refused).not.toContain('secret')
  })
})

describe('InboxService.publish with preference', () => {
  const wanted = { ...INPUT, preference: { event: 'order.shipped' } }

  it('asks about the item recipient on in_app and publishes what is allowed', async () => {
    const preferences = { isAllowed: jest.fn(async () => true) }

    await expect(serviceWith({ preferences }).publish(wanted)).resolves.toMatchObject({
      isSkipped: false
    })
    expect(preferences.isAllowed).toHaveBeenCalledWith({
      tenantId: 't',
      userId: 'u',
      event: 'order.shipped',
      channel: 'in_app'
    })
    expect(events).toHaveLength(1)
  })

  it('stores and announces nothing for a refusal, and records it', async () => {
    const preferences = { isAllowed: jest.fn(async () => false) }
    const service = serviceWith({ preferences })

    await expect(service.publish(wanted)).resolves.toEqual({ id: null, isSkipped: true })
    expect((await service.list(SCOPE)).items).toEqual([])
    expect(events).toEqual([])
    expect(entries).toEqual([
      expect.objectContaining({ channel: 'in_app', verb: 'skipped', purpose: 'order.shipped' })
    ])
  })

  it('fails when the refusal cannot be recorded and errors are kept', async () => {
    const preferences = { isAllowed: jest.fn(async () => false) }
    const service = serviceWith({ preferences, auditFails: true, swallowErrors: false })

    await expect(refusal(service.publish(wanted))).resolves.toEqual(
      expect.objectContaining({ code: 'notification.audit_failed' })
    )
    expect((await service.list(SCOPE)).items).toEqual([])
  })

  it('resolves and warns when the refusal cannot be recorded and errors are swallowed', async () => {
    const preferences = { isAllowed: jest.fn(async () => false) }
    const service = serviceWith({ preferences, auditFails: true })

    await expect(service.publish(wanted)).resolves.toEqual({ id: null, isSkipped: true })
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'NOTIFICATION_AUDIT_WRITE_FAILED' })
    )
  })

  it('publishes and warns once on a module without preferences', async () => {
    const service = serviceWith()

    await expect(service.publish(wanted)).resolves.toMatchObject({ isSkipped: false })
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'NOTIFICATION_PREFERENCES_NOT_CONFIGURED' })
    )
  })

  it.each([['a string'], [null]])('refuses the preference %j', async (preference) => {
    const preferences = { isAllowed: jest.fn(async () => true) }
    const service = serviceWith({ preferences })

    await expect(
      refusal(service.publish({ ...INPUT, preference } as never))
    ).resolves.toMatchObject({ code: 'notification.invalid_query' })
    expect((await service.list(SCOPE)).items).toEqual([])
  })
})

describe('InboxService.markRead and markAllRead', () => {
  it('marks, audits the count and announces it', async () => {
    const service = serviceWith()
    const first = await publishId(service)
    await publishId(service)
    entries = []
    events = []

    await expect(service.markRead({ ...SCOPE, ids: [first, 'unknown'] })).resolves.toEqual({
      updated: 1,
      unread: 1
    })
    expect(entries).toEqual([
      expect.objectContaining({
        channel: 'in_app',
        verb: 'inbox_read',
        outcome: 'requested',
        userId: 'u'
      }),
      expect.objectContaining({ verb: 'inbox_read', outcome: 'succeeded', metadata: { count: 1 } })
    ])
    expect(entries[0]).not.toHaveProperty('metadata')
    expect(entries[0]).not.toHaveProperty('purpose')
    expect({ ...events[0] }).toEqual({ ...SCOPE, kind: 'read', unread: 1 })

    await expect(service.markAllRead(SCOPE)).resolves.toEqual({ updated: 1, unread: 0 })
    expect(entries[3]).toMatchObject({
      verb: 'inbox_all_read',
      outcome: 'succeeded',
      metadata: { count: 1 }
    })
    expect({ ...events[1] }).toEqual({ ...SCOPE, kind: 'all_read', unread: 0 })
  })

  it('announces nothing for a mark that changed nothing, and still audits it', async () => {
    const service = serviceWith()

    await expect(service.markRead({ ...SCOPE, ids: ['unknown'] })).resolves.toEqual({
      updated: 0,
      unread: 0
    })
    await expect(service.markAllRead(SCOPE)).resolves.toEqual({ updated: 0, unread: 0 })
    expect(events).toEqual([])
    expect(entries.map((entry) => entry.metadata)).toEqual([
      undefined,
      { count: 0 },
      undefined,
      { count: 0 }
    ])
  })

  // The count is read after the write: what a concurrent publish appended in between is in it.
  it('counts an item appended between the write and the read', async () => {
    const service = serviceWith({
      over: storeWith({
        markAllRead: async (tenantId, userId, at, notBefore) => {
          const updated = await store.markAllRead(tenantId, userId, at, notBefore)
          await store.append(
            { ...SCOPE, id: 'later', type: 'a', title: 'b', createdAt: NOW, readAt: null },
            10,
            60
          )
          return updated
        }
      })
    })
    await publishId(service)

    await expect(service.markAllRead(SCOPE)).resolves.toEqual({ updated: 1, unread: 1 })
  })

  it('gives the store the retention bound', async () => {
    const markRead = jest.fn(async () => 0)
    const markAllRead = jest.fn(async () => 0)
    const service = serviceWith({ over: storeWith({ markRead, markAllRead }) })

    await service.markRead({ ...SCOPE, ids: ['a'] })
    await service.markAllRead(SCOPE)

    expect(markRead).toHaveBeenCalledWith('t', 'u', ['a'], NOW, NOW - 60_000)
    expect(markAllRead).toHaveBeenCalledWith('t', 'u', NOW, NOW - 60_000)
  })

  it('takes 100 ids and refuses 101', async () => {
    const service = serviceWith()
    const ids = Array.from({ length: 101 }, (_, index) => `id-${String(index)}`)

    await expect(service.markRead({ ...SCOPE, ids: ids.slice(1) })).resolves.toMatchObject({
      updated: 0
    })
    await expect(refusal(service.markRead({ ...SCOPE, ids }))).resolves.toEqual(
      expect.objectContaining({
        code: 'notification.limit_exceeded',
        details: { field: 'ids', max: 100 }
      })
    )
  })

  it.each([
    ['no list', 'a'],
    ['an empty list', []],
    ['an id that is not a string', [1]],
    ['an empty id', ['']],
    ['an id with a line break', ['a\n']]
  ])('refuses %s before the store is asked', async (_title, ids) => {
    const markRead = jest.fn(async () => 0)
    const service = serviceWith({ over: storeWith({ markRead }) })

    await expect(refusal(service.markRead({ ...SCOPE, ids } as never))).resolves.toEqual(
      expect.objectContaining({
        code: 'notification.invalid_query',
        details: { field: 'ids' }
      })
    )
    expect(markRead).not.toHaveBeenCalled()
  })

  it.each([
    ['markRead', (service: InboxService) => service.markRead({ ...SCOPE, ids: ['a'] })],
    ['markAllRead', (service: InboxService) => service.markAllRead(SCOPE)]
  ])(
    '%s records the failure and announces nothing when the store fails or answers no count',
    async (_title, call) => {
      for (const answer of [down, async () => -1]) {
        const service = serviceWith({
          over: storeWith({ markRead: answer, markAllRead: answer })
        })

        await expect(refusal(call(service))).resolves.toEqual(
          expect.objectContaining({
            code: 'notification.inbox_store_unavailable',
            details: { providerName: 'memory' }
          })
        )
      }
      expect(entries.map((entry) => entry.outcome)).toEqual([
        'requested',
        'failed',
        'requested',
        'failed'
      ])
      expect(events).toEqual([])
    }
  )

  it('says the items were marked when the count cannot be read', async () => {
    const service = serviceWith({ over: storeWith({ countUnread: down }) })

    await expect(refusal(service.markAllRead(SCOPE))).resolves.toEqual(
      expect.objectContaining({
        code: 'notification.inbox_store_unavailable',
        details: { providerName: 'memory', isApplied: true }
      })
    )
    expect(entries).toHaveLength(2)
  })

  it.each([true, false])(
    'refuses and marks nothing when the requested entry cannot be written (swallowErrors %s)',
    async (swallowErrors) => {
      await publishId(serviceWith())
      events = []
      const markRead = jest.spyOn(store, 'markRead')
      const markAllRead = jest.spyOn(store, 'markAllRead')
      const service = serviceWith({ auditFails: true, swallowErrors })

      await expect(refusal(service.markAllRead(SCOPE))).resolves.toEqual(
        expect.objectContaining({ code: 'notification.audit_failed' })
      )
      await expect(refusal(service.markRead({ ...SCOPE, ids: ['a'] }))).resolves.toEqual(
        expect.objectContaining({ code: 'notification.audit_failed' })
      )
      expect(markRead).not.toHaveBeenCalled()
      expect(markAllRead).not.toHaveBeenCalled()
      expect((await service.countUnread(SCOPE)).unread).toBe(1)
      expect(events).toEqual([])
    }
  )

  it('announces and resolves when only the outcome entry is lost', async () => {
    await publishId(serviceWith())
    events = []
    let calls = 0
    const service = serviceWith({ onCreate: () => (calls += 1) > 1, swallowErrors: false })

    await expect(service.markAllRead(SCOPE)).resolves.toEqual({ updated: 1, unread: 0 })
    expect(events).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'NOTIFICATION_AUDIT_WRITE_FAILED' })
    )
  })
})

// A realm changed by host code is refused as such, never reported as a store or audit failure.
describe('InboxService writes and a realm the host changed', () => {
  const plant = (): void => {
    Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
  }
  const counting = async (): Promise<number> => {
    plant()
    return 0
  }

  afterEach(() => {
    delete (Object.prototype as { planted?: number }).planted
  })

  it.each([
    ['publish', (service: InboxService) => service.publish(INPUT)],
    ['markAllRead', (service: InboxService) => service.markAllRead(SCOPE)]
  ])('%s refuses one changed while the count was read', async (_title, call) => {
    const service = serviceWith({ over: storeWith({ countUnread: counting }) })

    await expect(refusal(call(service))).resolves.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
    expect(events).toEqual([])
  })

  it('refuses one changed by the recipient mask of the entry', async () => {
    const options = {
      inbox: { maxItemsPerUser: 10, retentionSeconds: 60 },
      audit: {
        swallowErrors: true,
        maskRecipient: (value: string) => {
          plant()
          return value
        }
      }
    } as unknown as ResolvedNotificationOptions
    const service = new InboxService(options, store, {
      name: 'repo',
      create: async () => undefined
    })

    await expect(refusal(service.markAllRead(SCOPE))).resolves.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
  })
})

// The host changes the realm after an await: only the check that follows that host call sees it, so
// what each catch does with the refusal shows.
describe('InboxService and a realm changed by a host call that already yielded', () => {
  const later = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve))
    Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
  }
  const counting = async (): Promise<number> => {
    await later()
    return 0
  }
  const refused = { code: 'notification.invalid_scope_identifier' }

  afterEach(() => {
    delete (Object.prototype as { planted?: number }).planted
  })

  it.each([
    ['publish', (service: InboxService) => service.publish(INPUT)],
    ['markAllRead', (service: InboxService) => service.markAllRead(SCOPE)]
  ])('%s refuses one changed by the count, as the refusal it is', async (_title, call) => {
    const service = serviceWith({ over: storeWith({ countUnread: counting }) })

    await expect(refusal(call(service))).resolves.toMatchObject(refused)
    expect(warn).not.toHaveBeenCalled()
  })

  it('stops at one changed by the audit repository, before the count', async () => {
    const counted = jest.fn(async () => 0)
    const options = {
      inbox: { maxItemsPerUser: 10, retentionSeconds: 60 },
      audit: { swallowErrors: true, maskRecipient: (value: string) => value }
    } as unknown as ResolvedNotificationOptions
    const service = new InboxService(options, storeWith({ countUnread: counted }), {
      name: 'repo',
      create: later
    })

    await expect(refusal(service.markAllRead(SCOPE))).resolves.toMatchObject(refused)
    expect(counted).not.toHaveBeenCalled()
  })

  it('refuses one changed by the announcer and names who refused', async () => {
    const service = serviceWith({ announce: later })

    await expect(refusal(service.publish(INPUT))).resolves.toMatchObject({
      ...refused,
      message: expect.stringContaining('InboxService') as string
    })
  })
})

describe('InboxService failures after a write', () => {
  const causeOf = (call: Promise<unknown>): Promise<unknown> =>
    call.then(
      () => null,
      (reason: Error) => reason.cause
    )

  it('keeps what the store threw as the cause of an unreadable count', async () => {
    const service = serviceWith({ over: storeWith({ countUnread: down }) })

    await expect(causeOf(service.markAllRead(SCOPE))).resolves.toEqual(new Error('store down'))
  })

  it('keeps what the repository threw as the cause of a lost entry', async () => {
    const service = serviceWith({ auditFails: true, swallowErrors: false })

    await expect(causeOf(service.markAllRead(SCOPE))).resolves.toEqual(new Error('database down'))
  })

  it.each([
    [
      'an announcer that rejects',
      (): Setup => ({ announce: () => Promise.reject(new Error('down')) }),
      'failed or did not settle in 2000 ms'
    ],
    [
      'a count that cannot be read',
      (): Setup => ({ over: storeWith({ countUnread: down }) }),
      'was not sent because the unread count could not be read'
    ]
  ])('says why nothing was announced for %s', async (_title, setup, reason) => {
    await serviceWith(setup()).publish(INPUT)

    expect(warn.mock.calls.map(([line]) => (line as { message: string }).message)).toEqual([
      `[BYMAX_NOTIFICATION_INBOX_ANNOUNCE_FAILED] An inbox announcement ${reason}; the write is unaffected.`
    ])
  })
})

describe('InboxService announcements', () => {
  it.each([
    [
      'throws',
      (): void => {
        throw new Error('secret failure')
      }
    ],
    ['rejects', () => Promise.reject(new Error('secret failure'))]
  ])('never fails a write when the announcer %s, and logs no error text', async (_t, announce) => {
    await expect(serviceWith({ announce }).publish(INPUT)).resolves.toMatchObject({
      isSkipped: false
    })

    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret')
  })

  it('waits 2,000 ms for an announcer that does not settle, then goes on', async () => {
    jest.useFakeTimers({ doNotFake: ['Date'] })
    let isDone = false
    const call = serviceWith({ announce: () => new Promise<void>(() => undefined) })
      .publish(INPUT)
      .then(() => {
        isDone = true
      })

    await jest.advanceTimersByTimeAsync(1999)
    expect(isDone).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
    await call
    expect(isDone).toBe(true)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('leaves no timer behind for an announcer that settled', async () => {
    jest.useFakeTimers({ doNotFake: ['Date'] })

    await serviceWith({ announce: async () => undefined }).publish(INPUT)

    expect(jest.getTimerCount()).toBe(0)
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns once a minute, and again when the clock stepped back', async () => {
    const now = jest.spyOn(Date, 'now')
    const service = serviceWith({ announce: () => Promise.reject(new Error('down')) })
    const at = async (instant: number): Promise<number> => {
      now.mockReturnValue(instant)
      await service.publish(INPUT)
      return warn.mock.calls.length
    }

    expect(await at(NOW)).toBe(1)
    expect(await at(NOW)).toBe(1)
    expect(await at(NOW + 59_999)).toBe(1)
    expect(await at(NOW + 60_000)).toBe(2)
    expect(await at(NOW)).toBe(3)
  })
})

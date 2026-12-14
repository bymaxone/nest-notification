/**
 * @fileoverview `InboxService` reads: paging, scoping, input refusals and what a store may answer.
 * @layer test
 */

import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { NotificationException } from '../errors/notification-exception'
import type { IInboxStore, InboxItem } from '../interfaces/inbox-store.interface'
import type { INotificationLogRepository } from '../interfaces/notification-log-repository.interface'
import { InMemoryInboxStore } from './in-memory-inbox.store'
import { cursorOf } from './inbox-cursor'
import { InboxService } from './inbox.service'

const NOW = 1_000_000_000_000
const SCOPE = { tenantId: 't', userId: 'u' }
const RETENTION = 60

const options = (inbox?: object): ResolvedNotificationOptions =>
  (inbox ? { inbox } : {}) as ResolvedNotificationOptions

const noAudit: INotificationLogRepository = { name: 'none', create: () => Promise.resolve() }

const serviceOver = (store: IInboxStore): InboxService =>
  new InboxService(options({ maxItemsPerUser: 10, retentionSeconds: RETENTION }), store, noAudit)

const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  ...SCOPE,
  id,
  type: 'order.shipped',
  title: 'Shipped',
  createdAt: NOW,
  readAt: null,
  ...over
})

/** A store that answers what it is told to. */
function answering(list: unknown, unread: unknown = 0): IInboxStore {
  return {
    name: 'fake',
    list: jest.fn(async () => list),
    countUnread: jest.fn(async () => unread)
  } as unknown as IInboxStore
}

async function seeded(count: number): Promise<InboxService> {
  const store = new InMemoryInboxStore()
  for (let n = 1; n <= count; n += 1) {
    await store.append(item(`id-${String(n).padStart(3, '0')}`), 1000, RETENTION)
  }
  return serviceOver(store)
}

/** The code and details a call was refused with, or `null` when it was not. */
const refusal = (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => null,
    (reason: NotificationException) => (reason.getResponse() as { error: object }).error
  )

const ids = (items: ReadonlyArray<{ id: string }>): string[] => items.map(({ id }) => id)

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('InboxService.list', () => {
  it('pages newest first and says when there is no more', async () => {
    const inbox = await seeded(5)

    const first = await inbox.list({ ...SCOPE, limit: 2 })
    const second = await inbox.list({ ...SCOPE, limit: 2, cursor: first.nextCursor as string })
    const third = await inbox.list({ ...SCOPE, limit: 2, cursor: second.nextCursor as string })

    expect(ids(first.items)).toEqual(['id-005', 'id-004'])
    expect(ids(second.items)).toEqual(['id-003', 'id-002'])
    expect(ids(third.items)).toEqual(['id-001'])
    expect(third.nextCursor).toBeNull()
    expect(first.unread).toBe(5)
  })

  it('answers no cursor when the page holds exactly the last items', async () => {
    const inbox = await seeded(2)

    await expect(inbox.list({ ...SCOPE, limit: 2 })).resolves.toMatchObject({ nextCursor: null })
  })

  it('answers 20 items by default and accepts 1 and 100', async () => {
    const inbox = await seeded(101)

    expect((await inbox.list(SCOPE)).items).toHaveLength(20)
    expect((await inbox.list({ ...SCOPE, limit: 1 })).items).toHaveLength(1)
    expect((await inbox.list({ ...SCOPE, limit: 100 })).items).toHaveLength(100)
  })

  it('asks the store for one more than the page, above the retention instant', async () => {
    const store = answering([])

    await serviceOver(store).list({ ...SCOPE, limit: 5, isUnreadOnly: true })
    await serviceOver(store).list({ ...SCOPE, isUnreadOnly: false })

    expect(store.list).toHaveBeenNthCalledWith(1, 't', 'u', {
      limit: 6,
      isUnreadOnly: true,
      notBefore: NOW - RETENTION * 1000
    })
    expect(store.list).toHaveBeenNthCalledWith(2, 't', 'u', {
      limit: 21,
      isUnreadOnly: false,
      notBefore: NOW - RETENTION * 1000
    })
    expect(store.countUnread).toHaveBeenCalledWith('t', 'u', NOW - RETENTION * 1000)
  })

  it('answers the items without the tenant and the user', async () => {
    const full = item('a', {
      body: 'b',
      target: { kind: 'route', path: '/o/1' },
      readAt: NOW
    })
    const bare = item('b', { target: { kind: 'none' } })

    const { items } = await serviceOver(answering([full, bare])).list(SCOPE)

    expect(items).toStrictEqual([
      {
        id: 'a',
        type: 'order.shipped',
        title: 'Shipped',
        body: 'b',
        target: { kind: 'route', path: '/o/1' },
        createdAt: NOW,
        readAt: NOW
      },
      {
        id: 'b',
        type: 'order.shipped',
        title: 'Shipped',
        target: { kind: 'none' },
        createdAt: NOW,
        readAt: null
      }
    ])
  })

  it.each([
    ['a limit of 0', { limit: 0 }, 'limit'],
    ['a fraction', { limit: 1.5 }, 'limit'],
    ['a textual limit', { limit: '5' }, 'limit'],
    ['a cursor that is not text', { cursor: 5 }, 'cursor'],
    ['an empty cursor', { cursor: '' }, 'cursor'],
    ['a cursor outside base64url', { cursor: 'a b' }, 'cursor'],
    // That it is not decoded is pinned in inbox-cursor.spec.ts: the service refuses a spied built-in.
    ['an oversized cursor', { cursor: 'a'.repeat(1_000_000) }, 'cursor'],
    [
      'a cursor nobody issued',
      { cursor: Buffer.from('x'.repeat(40)).toString('base64url') },
      'cursor'
    ],
    ['a textual isUnreadOnly', { isUnreadOnly: 'true' }, 'isUnreadOnly']
  ])('refuses %s before it reads', async (_title, over, field) => {
    const store = answering([])

    await expect(
      refusal(serviceOver(store).list({ ...SCOPE, ...over } as never))
    ).resolves.toMatchObject({ code: 'notification.invalid_query', details: { field } })
    expect(store.list).not.toHaveBeenCalled()
  })

  // A decoder ignores the unused bits of the last character, so other texts hold the same bytes.
  it('refuses any text but the one it issued, even one that decodes to the same bytes', async () => {
    const inbox = await seeded(3)
    const { nextCursor } = await inbox.list({ ...SCOPE, limit: 1 })
    const issued = nextCursor as string
    const bytes = Buffer.from(issued, 'base64url')
    const twin = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_']
      .map((last) => `${issued.slice(0, -1)}${last}`)
      .find((text) => text !== issued && Buffer.from(text, 'base64url').equals(bytes))

    expect(twin).toBeDefined()
    await expect(refusal(inbox.list({ ...SCOPE, cursor: twin as string }))).resolves.toMatchObject({
      details: { field: 'cursor' }
    })
  })

  // The longest id the service accepts must still page.
  it('pages past ids of 128 characters', async () => {
    const store = new InMemoryInboxStore()
    for (const last of ['a', 'b']) {
      await store.append(item(`${'~'.repeat(127)}${last}`), 10, RETENTION)
    }
    const inbox = serviceOver(store)
    const first = await inbox.list({ ...SCOPE, limit: 1 })
    const second = await inbox.list({ ...SCOPE, limit: 1, cursor: first.nextCursor as string })

    expect(ids(second.items)).toEqual([`${'~'.repeat(127)}a`])
  })

  // A forged cursor carries a correct digest, so only the bounds on the id and the text stop it.
  it.each([
    ['an empty id', ''],
    ['an id longer than any accepted', 'a'.repeat(400)]
  ])('refuses a forged cursor of %s', async (_title, id) => {
    const forged = cursorOf(SCOPE.tenantId, SCOPE.userId, id)

    await expect(
      refusal(serviceOver(answering([])).list({ ...SCOPE, cursor: forged }))
    ).resolves.toMatchObject({ details: { field: 'cursor' } })
  })

  it('hands the store parameters with no prototype', async () => {
    const store = answering([])

    await serviceOver(store).list(SCOPE)

    const params = jest.mocked(store.list).mock.calls[0]?.[2] as object
    expect(Object.getPrototypeOf(params)).toBeNull()
  })

  it('refuses a limit above 100 instead of cutting it down', async () => {
    await expect(
      refusal(serviceOver(answering([])).list({ ...SCOPE, limit: 101 }))
    ).resolves.toEqual(
      expect.objectContaining({
        code: 'notification.limit_exceeded',
        details: { field: 'limit', max: 100 }
      })
    )
  })

  it.each([
    ['another tenant', { tenantId: 'other', userId: 'u' }],
    ['another user', { tenantId: 't', userId: 'other' }]
  ])('refuses the cursor of %s', async (_title, other) => {
    const inbox = await seeded(3)
    const { nextCursor } = await inbox.list({ ...SCOPE, limit: 1 })

    await expect(
      refusal(inbox.list({ ...other, cursor: nextCursor as string }))
    ).resolves.toMatchObject({ details: { field: 'cursor' } })
  })

  it.each([
    ['not an object', 'u', { field: 'input' }],
    ['null', null, { field: 'input' }]
  ])('refuses an input that is %s', async (_title, input, details) => {
    await expect(refusal(serviceOver(answering([])).list(input as never))).resolves.toMatchObject({
      details
    })
  })

  it.each([
    ['tenantId', { tenantId: ' ', userId: 'u' }],
    ['userId', { tenantId: 't', userId: '' }],
    ['tenantId', { tenantId: 'a'.repeat(129), userId: 'u' }],
    ['userId', { tenantId: 't', userId: 'a'.repeat(129) }]
  ])('refuses a %s that identifies nobody or is too long', async (parameter, scope) => {
    await expect(refusal(serviceOver(answering([])).list(scope))).resolves.toMatchObject({
      code: 'notification.invalid_scope_identifier',
      details: { boundary: 'InboxService', parameter }
    })
  })

  it('accepts identifiers of 128 characters', async () => {
    const scope = { tenantId: 'a'.repeat(128), userId: 'b'.repeat(128) }

    await expect(serviceOver(answering([])).list(scope)).resolves.toMatchObject({ items: [] })
  })

  it.each([
    ['not a list', {}],
    ['more than was asked', [item('a'), item('b'), item('c')]],
    ['an entry that is not an object', ['a']],
    ['a null entry', [null]],
    ['an item of another tenant', [item('a', { tenantId: 'other' })]],
    ['an item of another user', [item('a', { userId: 'other' })]],
    ['a numeric id', [item('a', { id: 5 as never })]],
    ['an empty id', [item('')]],
    ['an id of 129 characters', [item('a'.repeat(129))]],
    ['an id outside ASCII', [item('\u00e9')]],
    ['a numeric type', [item('a', { type: 5 as never })]],
    ['a missing title', [item('a', { title: undefined as never })]],
    ['a numeric body', [item('a', { body: 5 as never })]],
    ['a textual target', [item('a', { target: 'x' as never })]],
    ['a null target', [item('a', { target: null as never })]],
    ['a target of an unknown kind', [item('a', { target: { kind: 'url' } as never })]],
    ['a route without a path', [item('a', { target: { kind: 'route' } as never })]],
    ['a textual createdAt', [item('a', { createdAt: '1' as never })]],
    ['a createdAt that is not finite', [item('a', { createdAt: Infinity })]],
    ['a textual readAt', [item('a', { readAt: '1' as never })]]
  ])('reports a store that answers %s as unavailable', async (_title, answer) => {
    await expect(
      refusal(serviceOver(answering(answer)).list({ ...SCOPE, limit: 1 }))
    ).resolves.toMatchObject({
      code: 'notification.inbox_store_unavailable',
      details: { providerName: 'fake' }
    })
  })
})

describe('InboxService.countUnread', () => {
  it('answers the count of the store', async () => {
    await expect(serviceOver(answering([], 7)).countUnread(SCOPE)).resolves.toEqual({ unread: 7 })
  })

  it.each([[-1], [1.5], ['3'], [null]])('refuses a count of %p', async (count) => {
    await expect(
      refusal(serviceOver(answering([], count)).countUnread(SCOPE))
    ).resolves.toMatchObject({ code: 'notification.inbox_store_unavailable' })
  })

  it('keeps the failure of the store as the cause', async () => {
    const store = answering([])
    store.countUnread = async () => {
      throw new Error('connection lost')
    }

    await expect(serviceOver(store).countUnread(SCOPE)).rejects.toMatchObject({
      cause: { message: 'connection lost' }
    })
  })

  it('says why it refused an answer', async () => {
    await expect(serviceOver(answering('not a list')).list(SCOPE)).rejects.toMatchObject({
      cause: { message: 'The inbox store answered something that is not what was asked' }
    })
  })

  it('says why it refused an identifier that is too long', async () => {
    await expect(
      refusal(serviceOver(answering([])).countUnread({ ...SCOPE, userId: 'u'.repeat(129) }))
    ).resolves.toMatchObject({ details: { reason: 'longer than 128 characters' } })
  })

  // Changed while the call is awaited, so the check made before the await has already passed.
  it('refuses to answer after a realm that changed while the store was being awaited', async () => {
    const store = answering([])
    store.countUnread = async () => {
      await null
      Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
      return 0
    }

    try {
      await expect(refusal(serviceOver(store).countUnread(SCOPE))).resolves.toMatchObject({
        code: 'notification.invalid_scope_identifier'
      })
    } finally {
      delete (Object.prototype as { planted?: number }).planted
    }
  })

  // The store is host code: a realm it changed is refused, whatever it answered.
  it('refuses to answer after a store that changed the realm', async () => {
    const store = answering([])
    store.countUnread = async () => {
      Object.defineProperty(Object.prototype, 'planted', { configurable: true, value: 1 })
      return 0
    }

    try {
      await expect(refusal(serviceOver(store).countUnread(SCOPE))).resolves.toMatchObject({
        code: 'notification.invalid_scope_identifier'
      })
    } finally {
      delete (Object.prototype as { planted?: number }).planted
    }
  })
})

describe('InboxService.describeConfig', () => {
  it('names the store and the bounds', () => {
    expect(serviceOver(answering([])).describeConfig()).toEqual({
      isConfigured: true,
      store: 'fake',
      maxItemsPerUser: 10,
      retentionSeconds: RETENTION,
      hasAnnouncer: false,
      defaultLimit: 20,
      maxLimit: 100
    })
  })

  // A token provided by hand, without the option, configures nothing.
  it('is not configured without the option, store or no store', async () => {
    const inbox = new InboxService(options(), answering([]), noAudit)

    expect(inbox.describeConfig()).toMatchObject({ isConfigured: false, store: null })
    await expect(refusal(inbox.countUnread(SCOPE))).resolves.toMatchObject({
      code: 'notification.inbox_not_configured'
    })
  })
})

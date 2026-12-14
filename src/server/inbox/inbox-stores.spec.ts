/**
 * @fileoverview The bundled inbox stores against the public store contract, and what only their
 * own internals can show.
 * @layer test
 */

import { inboxStoreContract } from '../../testing/inbox-store-contract'
import type { NotificationException } from '../errors/notification-exception'
import type { InboxItem } from '../interfaces/inbox-store.interface'
import { hashTenantRecipient } from '../utils/hash'
import { InboxRedisDouble } from './__tests__/inbox-redis.double'
import { InMemoryInboxStore } from './in-memory-inbox.store'
import { RedisInboxStore } from './redis-inbox.store'

const ITEM: InboxItem = {
  id: 'a',
  tenantId: 't',
  userId: 'u',
  type: 'order.shipped',
  title: 'Shipped',
  createdAt: 100_000,
  readAt: null
}
const ALL = { limit: 10, isUnreadOnly: false, notBefore: 0 }

const redisStore = (): RedisInboxStore =>
  new RedisInboxStore({ redisClient: new InboxRedisDouble() })

describe.each([
  ['InMemoryInboxStore', () => new InMemoryInboxStore()],
  ['RedisInboxStore', redisStore]
])('%s', (name, make) => {
  for (const { name: title, run } of inboxStoreContract(make)) {
    it(title, run)
  }

  it('names itself and the parameter that identifies nobody', async () => {
    const refusal = await make()
      .list('t', ' ', ALL)
      .then(
        () => null,
        (reason: NotificationException) => reason.getResponse()
      )

    expect(refusal).toMatchObject({
      error: { details: { boundary: name, parameter: 'userId' } }
    })
  })

  // An item one retention older than the one being appended is gone, not only hidden.
  it('removes on append what has outlived the retention, and keeps what is exactly that old', async () => {
    const store = make()
    await store.append({ ...ITEM, id: 'a', createdAt: 99_999 }, 10, 1)
    await store.append({ ...ITEM, id: 'b', createdAt: 100_000 }, 10, 60)
    await store.append({ ...ITEM, id: 'c', createdAt: 101_000 }, 10, 1)

    expect((await store.list('t', 'u', ALL)).map((item) => item.id)).toEqual(['c', 'b'])
  })
})

describe('InMemoryInboxStore copies', () => {
  it('keeps its own copy of what it is given and of what it answers', async () => {
    const store = new InMemoryInboxStore()
    const given = { ...ITEM }
    await store.append(given, 10, 60)
    given.title = 'changed'
    const [answered] = await store.list('t', 'u', ALL)
    ;(answered as InboxItem).title = 'changed too'

    expect((await store.list('t', 'u', ALL))[0]?.title).toBe('Shipped')
    expect(store.name).toBe('memory')
  })
})

describe('InMemoryInboxStore order', () => {
  it('lists the later of two appends under one id first', async () => {
    const store = new InMemoryInboxStore()
    await store.append({ ...ITEM, title: 'earlier' }, 10, 60)
    await store.append({ ...ITEM, title: 'later' }, 10, 60)

    expect((await store.list('t', 'u', ALL)).map(({ title }) => title)).toEqual([
      'later',
      'earlier'
    ])
  })
})

describe('RedisInboxStore keys and answers', () => {
  it('uses three keys of one cluster slot, under its namespace, naming no one', async () => {
    const redis = new InboxRedisDouble()
    const store = new RedisInboxStore({ redisClient: redis, namespace: 'app' })
    await store.append(ITEM, 10, 60)
    const digest = hashTenantRecipient('t', 'u')

    expect(store.name).toBe('redis')
    expect(redis.calls[0]?.keys).toEqual([
      `app:inbox:{${digest}}:ids`,
      `app:inbox:{${digest}}:items`,
      `app:inbox:{${digest}}:read`
    ])
    expect(redis.calls[0]?.args.slice(4)).toEqual(['10', '60000', '40000'])
  })

  it('defaults the namespace to notification', async () => {
    const redis = new InboxRedisDouble()
    await new RedisInboxStore({ redisClient: redis }).countUnread('t', 'u', 0)

    expect(redis.calls[0]?.keys[0]).toMatch(/^notification:inbox:\{[0-9a-f]{64}\}:ids$/)
  })

  it.each([
    [false, '0'],
    [true, '1']
  ])('asks the script for unread only as %s with %s', async (isUnreadOnly, flag) => {
    const redis = new InboxRedisDouble()
    await new RedisInboxStore({ redisClient: redis }).list('t', 'u', { ...ALL, isUnreadOnly })

    expect(redis.calls[0]?.args).toEqual(['10', '', flag, '0'])
  })

  it('does not call the server to mark no id', async () => {
    const redis = new InboxRedisDouble()
    const store = new RedisInboxStore({ redisClient: redis })

    await expect(store.markRead('t', 'u', [], 1, 0)).resolves.toBe(0)
    expect(redis.calls).toHaveLength(0)
  })

  it('refuses a stored item that is not JSON without quoting it', async () => {
    const redis = new InboxRedisDouble()
    const store = new RedisInboxStore({ redisClient: redis })
    await store.append(ITEM, 10, 60)
    redis.corrupt('secret-title')

    await expect(store.list('t', 'u', ALL)).rejects.toThrow(
      new SyntaxError('A stored inbox item is not valid JSON')
    )
  })
})

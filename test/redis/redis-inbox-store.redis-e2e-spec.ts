/**
 * @fileoverview End-to-end proof of `RedisInboxStore` against a real Redis.
 * @layer test
 *
 * The unit suite drives the store through an in-process double, which cannot show that the Lua
 * scripts run on the server, that they compare ids as the port does, or that the keys expire.
 */

import { Redis } from 'ioredis'
import { GenericContainer } from 'testcontainers'
import type { StartedTestContainer } from 'testcontainers'

import { RedisInboxStore } from '@bymax-one/nest-notification'
import { inboxStoreContract } from '@bymax-one/nest-notification/testing'

const REDIS_IMAGE = 'redis:8-alpine'
const REDIS_PORT = 6379

describe('RedisInboxStore against a real Redis', () => {
  let container: StartedTestContainer
  let redis: Redis
  let namespace: string

  const store = (): RedisInboxStore => new RedisInboxStore({ redisClient: redis, namespace })
  const item = (id: string, createdAt: number) => ({
    id,
    tenantId: 't',
    userId: 'u',
    type: 'order.shipped',
    title: 'Shipped',
    createdAt,
    readAt: null
  })

  beforeAll(async () => {
    container = await new GenericContainer(REDIS_IMAGE).withExposedPorts(REDIS_PORT).start()
    redis = new Redis(container.getMappedPort(REDIS_PORT), container.getHost())
  })

  afterAll(async () => {
    await redis?.quit()
    await container?.stop()
  })

  beforeEach(() => {
    namespace = `e2e_${Math.random().toString(36).slice(2)}`
  })

  describe('the IInboxStore contract', () => {
    for (const { name, run } of inboxStoreContract(store)) {
      it(name, run)
    }
  })

  it('compares ids by code unit, not by the collation of a locale', async () => {
    const now = Date.now()
    await store().append(item('B', now), 10, 60)
    await store().append(item('a', now), 10, 60)

    const page = await store().list('t', 'u', {
      limit: 10,
      beforeId: 'a',
      isUnreadOnly: false,
      notBefore: 0
    })

    expect(page.map((held) => held.id)).toEqual(['B'])
  })

  it('expires every key of a pair one retention after its last item, the read key too', async () => {
    const now = Date.now()
    await store().append(item('a', now), 10, 60)
    await store().markRead('t', 'u', ['a'], now, 0)
    const keys = (await redis.keys(`${namespace}:inbox:*`)).sort()

    expect(keys).toHaveLength(3)
    for (const key of keys) {
      const ttl = await redis.pttl(key)
      expect(ttl).toBeGreaterThan(0)
      expect(ttl).toBeLessThanOrEqual(60_000)
    }
  })
})

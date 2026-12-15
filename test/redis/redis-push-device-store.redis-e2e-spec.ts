/**
 * @fileoverview End-to-end proof of `RedisPushDeviceStore` against a real Redis.
 * @layer test
 *
 * The unit suite drives the store through an in-process double, which cannot show that the Lua
 * scripts run on the server or that concurrent registrations hold the bound there.
 */

import { Redis } from 'ioredis'
import { GenericContainer } from 'testcontainers'
import type { StartedTestContainer } from 'testcontainers'

import { RedisPushDeviceStore } from '@bymax-one/nest-notification'
import { pushDeviceStoreContract } from '@bymax-one/nest-notification/testing'

const REDIS_IMAGE = 'redis:8-alpine'
const REDIS_PORT = 6379

describe('RedisPushDeviceStore against a real Redis', () => {
  let container: StartedTestContainer
  let redis: Redis
  let namespace: string

  const store = (): RedisPushDeviceStore =>
    new RedisPushDeviceStore({ redisClient: redis, namespace })
  const device = (token: string, userId: string, lastSeenAt: number) => ({
    tenantId: 't',
    userId,
    token,
    platform: 'ios' as const,
    registeredAt: lastSeenAt,
    lastSeenAt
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

  describe('the IPushDeviceStore contract', () => {
    for (const { name, run } of pushDeviceStoreContract(store)) {
      it(name, run)
    }
  })

  // `stringNumbers` makes ioredis answer every integer of a script as a string.
  describe('the contract on a client with stringNumbers', () => {
    let strings: Redis

    beforeAll(() => {
      strings = new Redis(container.getMappedPort(REDIS_PORT), container.getHost(), {
        stringNumbers: true
      })
    })

    afterAll(async () => {
      await strings?.quit()
    })

    const cases = pushDeviceStoreContract(
      () => new RedisPushDeviceStore({ redisClient: strings, namespace })
    )
    for (const { name, run } of cases) {
      it(name, run)
    }
  })

  it('leaves nothing behind for a token that moved and was removed', async () => {
    await store().upsert(device('a', 'first', 1), 10)
    await store().upsert(device('a', 'second', 2), 10)

    await expect(store().removeMany('t', ['a'])).resolves.toBe(1)

    await expect(redis.keys(`${namespace}:*`)).resolves.toEqual([])
  })

  it('sums the tenants into the platform total', async () => {
    await store().upsert(device('a', 'u', 1), 10)
    await store().upsert({ ...device('b', 'u', 2), tenantId: 'other' }, 10)

    await expect(store().countAll()).resolves.toBe(2)
  })

  it('sets no expiry on any key', async () => {
    await store().upsert(device('a', 'u', 1), 10)

    for (const key of await redis.keys(`${namespace}:*`)) {
      await expect(redis.ttl(key)).resolves.toBe(-1)
    }
  })
})

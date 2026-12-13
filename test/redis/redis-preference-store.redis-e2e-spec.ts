/**
 * @fileoverview End-to-end proof of `RedisNotificationPreferenceStore` against a real Redis.
 * @layer test
 *
 * The unit suite drives the store through an in-process double, which cannot show that the Lua
 * scripts run on the server, that a new row takes its version from the server clock, or that the
 * sixteen digits of that version survive the round trip.
 */

import { Redis } from 'ioredis'
import { GenericContainer } from 'testcontainers'
import type { StartedTestContainer } from 'testcontainers'

import { RedisNotificationPreferenceStore } from '@bymax-one/nest-notification'
import { notificationPreferenceStoreContract } from '@bymax-one/nest-notification/testing'

const REDIS_IMAGE = 'redis:8-alpine'
const REDIS_PORT = 6379

describe('RedisNotificationPreferenceStore against a real Redis', () => {
  let container: StartedTestContainer
  let redis: Redis
  let namespace: string

  const store = (): RedisNotificationPreferenceStore =>
    new RedisNotificationPreferenceStore({ redisClient: redis, namespace })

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

  describe('the INotificationPreferenceStore contract', () => {
    for (const { name, run } of notificationPreferenceStoreContract(store)) {
      it(name, run)
    }
  })

  it('takes the version of a new row from the server clock in microseconds, to the unit', async () => {
    const [seconds] = await redis.time()
    await store().set('t', 'u', { overrides: {}, updatedAt: 1 }, null)

    const first = await store().get('t', 'u')
    const [key] = await redis.keys(`${namespace}:preferences:*`)

    expect(Math.floor((first?.version ?? 0) / 1_000_000) - Number(seconds)).toBeLessThanOrEqual(5)
    expect(await redis.hget(key as string, 'version')).toBe(String(first?.version))
    await expect(
      store().set('t', 'u', { overrides: {}, updatedAt: 2 }, first?.version as number)
    ).resolves.toBe(true)
    expect((await store().get('t', 'u'))?.version).toBe((first?.version as number) + 1)
    await expect(redis.ttl(key as string)).resolves.toBe(-1)
  })
})

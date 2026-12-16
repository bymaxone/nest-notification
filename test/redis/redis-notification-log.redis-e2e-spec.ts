/**
 * @fileoverview End-to-end proof of `RedisNotificationLogRepository` against a real Redis.
 * @layer test
 *
 * The unit suite drives the repository through an in-process double, which cannot show that the Lua
 * script runs on the server, that a list never exceeds its cap under concurrency, that the order is
 * the one the port promises, or that the keys expire.
 */

import { Redis } from 'ioredis'
import { GenericContainer } from 'testcontainers'
import type { StartedTestContainer } from 'testcontainers'

import { RedisNotificationLogRepository } from '@bymax-one/nest-notification'
import type { NotificationLogEntry } from '@bymax-one/nest-notification'
import { notificationLogReaderContract } from '@bymax-one/nest-notification/testing'

const REDIS_IMAGE = 'redis:8-alpine'
const REDIS_PORT = 6379

describe('RedisNotificationLogRepository against a real Redis', () => {
  let container: StartedTestContainer
  let redis: Redis
  let namespace: string

  const repository = (
    options: Partial<ConstructorParameters<typeof RedisNotificationLogRepository>[0]> = {}
  ): RedisNotificationLogRepository =>
    new RedisNotificationLogRepository({ redisClient: redis, namespace, ...options })
  const entry = (change: Partial<NotificationLogEntry> = {}): NotificationLogEntry => ({
    timestamp: Date.now(),
    tenantId: 't',
    channel: 'email',
    verb: 'sent',
    recipient: 'john@example.com',
    providerName: 'p',
    ...change
  })
  const window = (tenantId: string | null) =>
    ({ tenantId, entryClass: 'delivery', from: 0, to: Date.now() + 60_000, limit: 100 }) as const

  const walk = async (repo: RedisNotificationLogRepository): Promise<string[]> => {
    const walked: string[] = []
    let cursor: string | undefined
    do {
      const page = await repo.query({ ...window('t'), limit: 7, ...(cursor ? { cursor } : {}) })
      walked.push(...page.items.map((item) => item.userId as string))
      cursor = page.nextCursor ?? undefined
    } while (cursor !== undefined)
    return walked
  }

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

  describe('the notification log reader contract', () => {
    for (const { name, run } of notificationLogReaderContract(() => {
      const both = repository()
      return { writer: both, reader: both }
    })) {
      it(name, run)
    }
  })

  it('never lets a list exceed its cap under concurrent writes', async () => {
    const repo = repository({ maxEntriesPerTenant: 5, maxEntriesPlatform: 8 })
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        repo.create(entry({ tenantId: index % 2 === 0 ? 'a' : 'b', timestamp: Date.now() + index }))
      )
    )
    expect(await redis.llen(`{${namespace}:log}:p:delivery`)).toBe(8)
    expect((await repo.query(window('a'))).items).toHaveLength(5)
    expect((await repo.query(window('b'))).items).toHaveLength(5)
    expect((await repo.query(window(null))).items).toHaveLength(8)
  })

  it('answers the newest written first', async () => {
    const repo = repository()
    for (let index = 0; index < 20; index += 1) await repo.create(entry({ userId: `u${index}` }))
    const walked = await walk(repo)
    expect(walked).toEqual(Array.from({ length: 20 }, (_, index) => `u${19 - index}`))
  })

  it('numbers every concurrent write once, across every page', async () => {
    const repo = repository()
    await Promise.all(
      Array.from({ length: 20 }, (_, index) => repo.create(entry({ userId: `u${index}` })))
    )
    const walked = await walk(repo)
    expect(walked).toHaveLength(20)
    expect(new Set(walked).size).toBe(20)
  })

  it('renews the expiry of both lists on a write', async () => {
    const repo = repository({ retentionSeconds: 100 })
    await repo.create(entry())
    const keys = [
      `{${namespace}:log}:p:delivery`,
      ...((await redis.keys(`{${namespace}:log}:t:*`)) as string[])
    ]
    expect(keys).toHaveLength(2)
    for (const key of keys) await redis.expire(key, 5)
    await repo.create(entry())
    for (const key of keys) expect(await redis.ttl(key)).toBeGreaterThan(5)
  })

  it('drops both lists once the retention has passed', async () => {
    const repo = repository({ retentionSeconds: 1 })
    await repo.create(entry())
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await redis.keys(`{${namespace}:log}:*`)).toEqual([`{${namespace}:log}:seq`])
    expect((await repo.query(window('t'))).items).toHaveLength(0)
  })

  it('writes an entry with a blank tenant id and shows it to a platform read only', async () => {
    const repo = repository()
    await expect(repo.create(entry({ tenantId: '' }))).resolves.toBeUndefined()
    expect((await repo.query(window(null))).items.map((item) => item.tenantId)).toEqual([''])
    expect((await repo.query(window('t'))).items).toHaveLength(0)
    await expect(repo.query(window(''))).rejects.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
  })

  it('stores the recipient masked and never the metadata', async () => {
    const repo = repository()
    await repo.create(entry({ metadata: { secret: 'planted-meta' } }))
    const stored = JSON.stringify(await redis.lrange(`{${namespace}:log}:p:delivery`, 0, -1))
    expect(stored).not.toContain('john@example.com')
    expect(stored).not.toContain('planted-meta')
    expect(stored).toContain('j***@example.com')
  })
})

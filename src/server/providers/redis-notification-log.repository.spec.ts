/**
 * @fileoverview Pins RedisNotificationLogRepository against the shared notification-log reader
 *   contract and its own behaviour: one atomic write that numbers, pushes, trims and expires, a
 *   single cluster hash tag per namespace, masked recipients, per-list caps, retention, malformed
 *   elements and tenant ids, and cursor paging.
 * @layer infrastructure
 */

import { createHash } from 'node:crypto'

import { notificationLogReaderContract } from '../../testing/notification-log-reader-contract'
import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import { LogRedisDouble } from './__tests__/log-redis.double'
import {
  RedisNotificationLogRepository,
  type RedisNotificationLogOptions
} from './redis-notification-log.repository'

const NOW = 1_700_000_000_000

function make(
  change: Partial<Omit<RedisNotificationLogOptions, 'redisClient'>> = {},
  redis = new LogRedisDouble()
): RedisNotificationLogRepository {
  return new RedisNotificationLogRepository({ redisClient: redis, now: () => NOW, ...change })
}

function entry(change: Partial<NotificationLogEntry> = {}): NotificationLogEntry {
  return {
    timestamp: NOW,
    tenantId: 't1',
    channel: 'email',
    verb: 'sent',
    recipient: 'john@example.com',
    providerName: 'p',
    ...change
  }
}

function detailsOf(error: unknown): unknown {
  return (error as { getResponse: () => { error: { details: unknown } } }).getResponse().error
    .details
}

function window(tenantId: string | null, entryClass: 'delivery' | 'activity' = 'delivery') {
  return { tenantId, entryClass, from: 0, to: NOW * 2, limit: 100 } as const
}

describe('RedisNotificationLogRepository contract', () => {
  for (const { name, run } of notificationLogReaderContract(() => {
    const both = make()
    return { writer: both, reader: both }
  })) {
    it(name, run)
  }
})

describe('RedisNotificationLogRepository', () => {
  it('should declare the retention and the per-tenant delivery cap it applies', () => {
    expect(make().limits).toEqual({ retentionSeconds: 604_800, maxEntriesPerTenant: 1000 })
    expect(
      make({ retentionSeconds: 90, maxEntriesPerTenant: 7, maxActivityPerTenant: 3 }).limits
    ).toEqual({
      retentionSeconds: 90,
      maxEntriesPerTenant: 7
    })
  })

  it('is named redis', () => {
    expect(make().name).toBe('redis')
  })

  it('writes with one atomic call that numbers, pushes, trims and expires', async () => {
    const redis = new LogRedisDouble()
    await make({}, redis).create(entry())
    expect(redis.calls).toHaveLength(1)
    const [call] = redis.calls
    expect(call?.keys).toHaveLength(3)
    expect(call?.args.slice(1)).toEqual(['1000', '5000', '604800'])
  })

  it('keeps every key under one cluster hash tag of the namespace', async () => {
    const redis = new LogRedisDouble()
    await make({ namespace: 'app' }, redis).create(entry())
    for (const key of redis.calls[0]?.keys ?? []) {
      expect(key.startsWith('{app:log}:')).toBe(true)
    }
  })

  it('defaults the namespace to notification', async () => {
    const redis = new LogRedisDouble()
    await make({}, redis).create(entry())
    expect(redis.calls[0]?.keys[0]).toBe('{notification:log}:seq')
  })

  it('reads a list together with the sequence key of the same namespace', async () => {
    const redis = new LogRedisDouble()
    const repo = make({ namespace: 'app' }, redis)
    await repo.create(entry())
    await repo.query(window('t1'))
    const read = redis.calls[1]
    expect(read?.keys).toHaveLength(2)
    expect(read?.keys[1]).toBe('{app:log}:seq')
    expect(read?.keys[0]?.startsWith('{app:log}:')).toBe(true)
  })

  it('stores the recipient masked whatever it was given, and never the metadata', async () => {
    const redis = new LogRedisDouble()
    const repo = make({}, redis)
    await repo.create(entry({ metadata: { secret: 'planted-meta' } }))
    await repo.create(entry({ channel: 'push', recipient: 'tok-abcdefghij-123456' }))
    const stored = JSON.stringify([...redis.lists.values()])
    expect(stored).not.toContain('john@example.com')
    expect(stored).not.toContain('planted-meta')
    expect(stored).not.toContain('abcdefghij')
    const items = (await repo.query(window('t1'))).items
    expect(items.map((item) => item.recipient)).toEqual(['123456', 'j***@example.com'])
  })

  it('keeps the push reasons of an entry, which are counts and no token', async () => {
    const repo = make()
    await repo.create(entry({ channel: 'push', pushReasons: { rate_limited: 3 } }))

    expect((await repo.query(window('t1'))).items[0]?.pushReasons).toEqual({ rate_limited: 3 })
  })

  it('trims each list to its own cap, tenant apart from platform and class from class', async () => {
    const redis = new LogRedisDouble()
    const repo = make(
      {
        maxEntriesPerTenant: 2,
        maxActivityPerTenant: 1,
        maxEntriesPlatform: 3,
        maxActivityPlatform: 2
      },
      redis
    )
    for (let index = 0; index < 4; index += 1) {
      await repo.create(entry({ timestamp: NOW + index }))
      await repo.create(entry({ tenantId: 't2', timestamp: NOW + index }))
    }
    for (let index = 0; index < 3; index += 1) {
      await repo.create(entry({ verb: 'inbox_read', channel: 'in_app', timestamp: NOW + index }))
    }
    expect((await repo.query(window('t1'))).items.map((item) => item.timestamp - NOW)).toEqual([
      3, 2
    ])
    expect((await repo.query(window(null))).items).toHaveLength(3)
    expect((await repo.query(window('t1', 'activity'))).items).toHaveLength(1)
    expect((await repo.query(window(null, 'activity'))).items).toHaveLength(2)
  })

  it('renews the expiry of both lists with the retention', async () => {
    const redis = new LogRedisDouble()
    await make({ retentionSeconds: 60 }, redis).create(entry())
    expect([...redis.expiry.values()]).toEqual([60, 60])
  })

  it('does not return an entry older than the retention', async () => {
    const repo = make({ retentionSeconds: 10 })
    await repo.create(entry({ timestamp: NOW - 10_001 }))
    await repo.create(entry({ timestamp: NOW - 10_000 }))
    expect((await repo.query(window('t1'))).items.map((item) => item.timestamp)).toEqual([
      NOW - 10_000
    ])
  })

  it('skips an element it did not write', async () => {
    const redis = new LogRedisDouble()
    const repo = make({}, redis)
    await repo.create(entry())
    const [key] = [...redis.lists.keys()]
    redis.lists.set(key as string, ['2:{not json', ...(redis.lists.get(key as string) ?? [])])
    expect((await repo.query(window('t1'))).items).toHaveLength(1)
  })

  it.each([[''], ['  '], ['tenant\u0001id']])(
    'writes an entry whose tenant id is %j, to the platform list and to no tenant read',
    async (tenantId) => {
      const repo = make()
      await expect(repo.create(entry({ tenantId }))).resolves.toBeUndefined()
      expect((await repo.query(window(null))).items).toHaveLength(1)
      expect((await repo.query(window('t1'))).items).toHaveLength(0)
    }
  )

  it('skips an element that is valid JSON but not an entry', async () => {
    const redis = new LogRedisDouble()
    const repo = make({}, redis)
    await repo.create(entry())
    const [key] = [...redis.lists.keys()]
    redis.lists.set(key as string, ['9:null', '8:5', ...(redis.lists.get(key as string) ?? [])])
    expect((await repo.query(window('t1'))).items).toHaveLength(1)
  })

  describe('an ill-formed tenant id on a write', () => {
    // The lone surrogates are built from code units, so no escape has to survive an editor.
    const high = String.fromCharCode(0xd800)
    const low = String.fromCharCode(0xdc00)

    it.each([[undefined], [7]])(
      'refuses %j, which is not a string, and writes nothing',
      async (tenantId) => {
        const redis = new LogRedisDouble()
        const refusal = await make({}, redis)
          .create(entry({ tenantId: tenantId as never }))
          .catch((error: unknown) => error)
        expect(refusal).toMatchObject({ code: 'notification.invalid_scope_identifier' })
        expect(detailsOf(refusal)).toEqual({
          boundary: 'NotificationLogWriter',
          parameter: 'tenantId',
          reason: `expected a string, received ${typeof tenantId}`
        })
        expect(redis.calls).toHaveLength(0)
      }
    )

    it.each([
      ['a high surrogate', `a${high}`],
      ['a low surrogate', `a${low}`],
      ['a lone surrogate alone', high],
      ['a lone surrogate between two letters', `a${low}b`]
    ])('refuses %s and writes nothing', async (_name, tenantId) => {
      const redis = new LogRedisDouble()
      const refusal = await make({}, redis)
        .create(entry({ tenantId }))
        .catch((error: unknown) => error)
      expect(refusal).toMatchObject({ code: 'notification.invalid_scope_identifier' })
      expect(detailsOf(refusal)).toEqual({
        boundary: 'NotificationLogWriter',
        parameter: 'tenantId',
        reason: 'is not well-formed UTF-16'
      })
      expect(JSON.stringify(refusal)).not.toContain(tenantId)
      expect(redis.calls).toHaveLength(0)
    })

    it('keeps two ill-formed ids that hash alike from sharing a list', async () => {
      const redis = new LogRedisDouble()
      const repo = make({}, redis)
      await repo.create(entry({ tenantId: `a${high}` })).catch(() => undefined)
      await repo.create(entry({ tenantId: `a${low}` })).catch(() => undefined)
      expect(redis.lists.size).toBe(0)
    })

    it.each([
      ['a blank id', ''],
      ['a pair of surrogates', 'a\u{1F600}'],
      ['a plain id', 'tenant-1']
    ])('still writes %s', async (_name, tenantId) => {
      const redis = new LogRedisDouble()
      await make({}, redis).create(entry({ tenantId }))
      expect(redis.calls).toHaveLength(1)
    })
  })

  it.each([
    ['null', null],
    ['an object', { 0: '1' }],
    ['a string', '1'],
    ['a number', 1]
  ])('refuses a reply to a read that is %s, as a failed log read', async (_name, reply) => {
    const refusal = await new RedisNotificationLogRepository({
      redisClient: { eval: async () => reply },
      now: () => NOW
    })
      .query(window('t1'))
      .catch((error: unknown) => error)
    expect(refusal).toMatchObject({
      code: 'notification.audit_log_failed',
      message: 'The audit log store returned an unreadable reply'
    })
  })

  it('answers an empty page for a list that does not exist', async () => {
    expect(await make().query(window('nobody'))).toEqual({ items: [], nextCursor: null })
  })

  it.each([
    ['maxEntriesPerTenant', 0],
    ['maxActivityPerTenant', -1],
    ['maxEntriesPlatform', 1.5],
    ['maxActivityPlatform', Number.NaN],
    ['retentionSeconds', 0]
  ])('refuses %s of %p, naming it', (name, value) => {
    let refusal: unknown
    try {
      make({ [name]: value })
    } catch (error) {
      refusal = error
    }
    expect(refusal).toMatchObject({ code: 'notification.invalid_query' })
    expect(detailsOf(refusal)).toEqual({ field: name })
  })

  describe('cursor', () => {
    async function seeded(): Promise<RedisNotificationLogRepository> {
      const repo = make()
      for (let index = 0; index < 11; index += 1) await repo.create(entry())
      return repo
    }

    it.each([
      ['0'],
      ['01'],
      ['-1'],
      ['1.5'],
      [' 1'],
      ['1 '],
      ['x1'],
      ['1x'],
      ['12345678901234567'],
      ['12'],
      ['']
    ])('refuses the cursor %j, naming the cursor field', async (cursor) => {
      const repo = await seeded()
      const refusal = await repo.query({ ...window('t1'), cursor }).then(
        () => undefined,
        (error: unknown) => error
      )
      expect(refusal).toMatchObject({ code: 'notification.invalid_query' })
      expect(detailsOf(refusal)).toEqual({ field: 'cursor' })
    })

    it.each([['1'], ['10'], ['11']])(
      'answers the cursor %j, up to the last number issued',
      async (cursor) => {
        const repo = await seeded()
        const page = await repo.query({ ...window('t1'), cursor })
        expect(page.items).toHaveLength(Number(cursor) - 1)
      }
    )
  })

  it('reads the real clock when none is given', async () => {
    const repo = new RedisNotificationLogRepository({ redisClient: new LogRedisDouble() })
    await repo.create(entry({ timestamp: Date.now() }))
    expect((await repo.query({ ...window('t1'), to: Date.now() + 1000 })).items).toHaveLength(1)
  })
})

describe('RedisNotificationLogRepository, the platform bucket', () => {
  const digest = (value: string): string => createHash('sha256').update(value).digest('hex')

  it('should write the platform entry with one call that touches its own list only', async () => {
    const redis = new LogRedisDouble()
    const repository = make({}, redis)

    await repository.create(entry({ tenantId: null }))

    expect(redis.calls).toHaveLength(1)
    expect(redis.calls[0]?.keys).toHaveLength(2)
    expect(redis.calls[0]?.keys.some((key) => key.includes('p:'))).toBe(false)
  })

  it('should write the platform entry to the sequence and the platform list with its own script', async () => {
    const redis = new LogRedisDouble()
    const repository = make({}, redis)

    await repository.create(entry({ tenantId: null }))
    await repository.create(entry({ tenantId: 't1' }))

    const [platform, tenant] = redis.calls
    expect(platform?.keys).toEqual([
      '{notification:log}:seq',
      `{notification:log}:t:${digest('platform:delivery')}`
    ])
    expect(platform?.script).not.toContain('KEYS[3]')
    expect(tenant?.script).toContain('KEYS[3]')
    expect(platform?.args).toHaveLength(3)
    expect(Number(platform?.args[1])).toBeGreaterThan(0)
    expect(platform?.args[2]).toBe(tenant?.args[3])
  })

  it('should read the platform entry from listPlatformEntries and from no other read', async () => {
    const repository = make()
    await repository.create(entry({ tenantId: null }))
    await repository.create(entry({ tenantId: 't1' }))

    const platform = await repository.listPlatformEntries(window(null))
    const aggregate = await repository.query(window(null))
    const tenant = await repository.query(window('t1'))

    expect(platform.items.map((item) => item.tenantId)).toEqual([null])
    expect(aggregate.items.map((item) => item.tenantId)).toEqual(['t1'])
    expect(tenant.items.map((item) => item.tenantId)).toEqual(['t1'])
  })

  it.each([
    ['platform'],
    ['platform:delivery'],
    ['delivery'],
    ['null'],
    [digest('platform')],
    [digest('platform:delivery')],
    [`${digest('platform')}:delivery`]
  ])('should keep a tenant named %j apart from the platform list', async (tenantId) => {
    const redis = new LogRedisDouble()
    const repository = make({}, redis)

    await repository.create(entry({ tenantId: null, purpose: 'platform-own' }))
    await repository.create(entry({ tenantId, purpose: 'tenant-own' }))

    const [platformCall, tenantCall] = redis.calls
    expect(tenantCall?.keys[1]).not.toBe(platformCall?.keys[1])
    expect(tenantCall?.keys[1]).not.toBe(platformCall?.keys[0])
    const platform = await repository.listPlatformEntries(window(null))
    const own = await repository.query(window(tenantId))
    expect(platform.items.map((item) => item.purpose)).toEqual(['platform-own'])
    expect(own.items.map((item) => item.purpose)).toEqual(['tenant-own'])
  })

  it('should name the platform list by a digest no tenant digest input can equal', () => {
    // A tenant list is t:sha256("<64 hex digits>:<class>"); the platform list is
    // t:sha256("platform:<class>"). The two inputs differ in length, so equal keys would need a
    // SHA-256 collision between them.
    for (const entryClass of ['delivery', 'activity']) {
      const tenantInput = `${digest('platform')}:${entryClass}`
      const platformInput = `platform:${entryClass}`

      expect(tenantInput).not.toBe(platformInput)
      expect(tenantInput.length).not.toBe(platformInput.length)
    }
  })

  it('should refuse a platform read with a malformed query, naming the field', async () => {
    const repository = make()

    const refusal = await repository
      .listPlatformEntries({ ...window(null), limit: 0 })
      .catch((error: unknown) => error)

    expect(refusal).toMatchObject({ code: 'notification.invalid_query' })
    expect(detailsOf(refusal)).toEqual({ field: 'limit' })
  })

  it('should accept a null tenant on a write where an ill-formed one is refused', async () => {
    const repository = make()

    await expect(repository.create(entry({ tenantId: null }))).resolves.toBeUndefined()
    await expect(repository.create(entry({ tenantId: '\ud800' }))).rejects.toBeDefined()
  })
})

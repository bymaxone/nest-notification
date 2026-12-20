/**
 * @fileoverview Specs for the in-memory audit repository and reader.
 * @layer test
 */

import type { NotificationLogEntry } from '../interfaces/notification-log-repository.interface'
import { notificationLogReaderContract } from '../../testing/notification-log-reader-contract'

import { InMemoryNotificationLogRepository } from './in-memory-notification-log.repository'

const NOW = 1_700_000_000_000

/** A repository whose clock stands at {@link NOW}, so entries stamped there have not lapsed. */
function make(
  options: ConstructorParameters<typeof InMemoryNotificationLogRepository>[0] = {}
): InMemoryNotificationLogRepository {
  return new InMemoryNotificationLogRepository({ now: () => NOW, ...options })
}

/** The repository as a caller without the types builds it: any options, no compile-time check. */
function untyped(options: Record<string, unknown>): InMemoryNotificationLogRepository {
  const made: unknown = Reflect.construct(InMemoryNotificationLogRepository, [
    { now: () => NOW, ...options }
  ])
  if (!(made instanceof InMemoryNotificationLogRepository)) throw new Error('not constructed')
  return made
}

/** The lists the repository holds, by tenant (`null` for the platform's), which only it can tell. */
function heldLists(repo: InMemoryNotificationLogRepository): Map<string | null, string[]> {
  const platform: unknown = Reflect.get(repo, 'platform')
  const tenants: unknown = Reflect.get(repo, 'tenants')
  if (!(platform instanceof Map) || !(tenants instanceof Map)) throw new Error('not Maps')
  const held = new Map<string | null, string[]>([[null, [...platform.keys()].map(String)]])
  for (const [tenantId, lists] of tenants) {
    if (!(lists instanceof Map)) throw new Error('a tenant holds no Map')
    held.set(String(tenantId), [...lists.keys()].map(String))
  }
  return held
}

/** The keys of the lists the repository holds: `delivery:*` for the platform, `delivery:t:<id>`. */
function heldKeys(repo: InMemoryNotificationLogRepository): string[] {
  return [...heldLists(repo)].flatMap(([tenantId, classes]) =>
    classes.map((entryClass) =>
      tenantId === null ? `${entryClass}:*` : `${entryClass}:t:${tenantId}`
    )
  )
}

/** Fails unless every tenant counted against the cap holds a list, and no more than `max` are. */
function expectCapToMatchLists(repo: InMemoryNotificationLogRepository, max: number): void {
  const tenants = [...heldLists(repo)].filter(([tenantId]) => tenantId !== null)
  expect(tenants.length).toBeLessThanOrEqual(max)
  for (const [, classes] of tenants) expect(classes.length).toBeGreaterThan(0)
}

/** How many entries the repository holds in one tenant's list of a class. */
function heldEntryCount(
  repo: InMemoryNotificationLogRepository,
  tenantId: string,
  entryClass: 'delivery' | 'activity'
): number {
  const tenants: unknown = Reflect.get(repo, 'tenants')
  if (!(tenants instanceof Map)) throw new Error('no tenants map')
  const lists: unknown = tenants.get(tenantId)
  if (!(lists instanceof Map)) throw new Error('no lists held')
  const list: unknown = lists.get(entryClass)
  if (!Array.isArray(list)) throw new Error('no list held')
  return list.length
}

/** What a refusal names, from the catalog body. */
function detailsOf(error: unknown): unknown {
  return (error as { getResponse: () => { error: { details: unknown } } }).getResponse().error
    .details
}

function entry(change: Partial<NotificationLogEntry> = {}): NotificationLogEntry {
  return {
    timestamp: NOW,
    tenantId: 't1',
    channel: 'email',
    verb: 'sent',
    recipient: 'r',
    providerName: 'p',
    ...change
  }
}

function window(tenantId: string | null, entryClass: 'delivery' | 'activity' = 'delivery') {
  return { tenantId, entryClass, from: 0, to: NOW * 2, limit: 100 } as const
}

describe('InMemoryNotificationLogRepository contract', () => {
  const repository = (): InMemoryNotificationLogRepository => make()
  for (const { name, run } of notificationLogReaderContract(() => {
    const both = repository()
    return { writer: both, reader: both }
  })) {
    it(name, run)
  }
})

describe('InMemoryNotificationLogRepository', () => {
  it('should declare the retention and the per-tenant delivery cap it applies', () => {
    expect(make().limits).toEqual({ retentionSeconds: 604_800, maxEntriesPerTenant: 1000 })
    expect(
      make({ retentionSeconds: 90, maxEntriesPerTenant: 7, maxActivityPerTenant: 3 }).limits
    ).toEqual({
      retentionSeconds: 90,
      maxEntriesPerTenant: 7
    })
  })

  it('is named memory', () => {
    expect(make().name).toBe('memory')
  })

  it('keeps the newest entries of a tenant up to its cap and no more', async () => {
    const repo = make({ maxEntriesPerTenant: 2 })
    for (let index = 0; index < 4; index += 1) {
      await repo.create(entry({ timestamp: NOW + index }))
    }
    const page = await repo.query(window('t1'))
    expect(page.items.map((item) => item.timestamp - NOW)).toEqual([3, 2])
  })

  it('caps the activity list with its own bound, apart from the delivery list', async () => {
    const repo = make({ maxActivityPerTenant: 1 })
    await repo.create(entry({ verb: 'inbox_read', channel: 'in_app', timestamp: NOW }))
    await repo.create(entry({ verb: 'inbox_read', channel: 'in_app', timestamp: NOW + 1 }))
    await repo.create(entry({ timestamp: NOW }))
    await repo.create(entry({ timestamp: NOW + 1 }))
    expect((await repo.query(window('t1', 'activity'))).items).toHaveLength(1)
    expect((await repo.query(window('t1'))).items).toHaveLength(2)
  })

  it('caps the platform lists apart from the tenant lists, each class by its own bound', async () => {
    const repo = make({ maxEntriesPlatform: 1, maxActivityPlatform: 2 })
    for (const tenantId of ['a', 'b', 'c']) {
      await repo.create(entry({ tenantId }))
      await repo.create(entry({ tenantId, verb: 'inbox_read', channel: 'in_app' }))
    }
    const owners = async (entryClass: 'delivery' | 'activity'): Promise<(string | null)[]> =>
      (await repo.query(window(null, entryClass))).items.map((item) => item.tenantId)

    expect(await owners('delivery')).toEqual(['c'])
    expect(await owners('activity')).toEqual(['c', 'b'])
    expect((await repo.query(window('a'))).items).toHaveLength(1)
  })

  it('drops an entry older than the retention and keeps one at its edge', async () => {
    let now = NOW
    const repo = new InMemoryNotificationLogRepository({ retentionSeconds: 10, now: () => now })
    await repo.create(entry({ timestamp: NOW }))
    await repo.create(entry({ timestamp: NOW + 5000 }))
    now = NOW + 10_000
    expect((await repo.query(window('t1'))).items.map((item) => item.timestamp)).toEqual([
      NOW + 5000,
      NOW
    ])
    now = NOW + 10_001
    expect((await repo.query(window('t1'))).items.map((item) => item.timestamp)).toEqual([
      NOW + 5000
    ])
  })

  it('prunes what lapsed when it writes, so the cap counts live entries only', async () => {
    let now = NOW
    const repo = new InMemoryNotificationLogRepository({
      retentionSeconds: 10,
      maxEntriesPerTenant: 2,
      now: () => now
    })
    await repo.create(entry({ timestamp: NOW }))
    await repo.create(entry({ timestamp: NOW + 1 }))
    now = NOW + 10_500
    await repo.create(entry({ timestamp: now }))
    expect((await repo.query(window('t1'))).items.map((item) => item.timestamp)).toEqual([now])
  })

  it('does not let a caller change a kept entry through what it wrote or read', async () => {
    const repo = make()
    const written = entry({ details: { a: 1 } })
    await repo.create(written)
    written.details = { a: 2 }
    const [read] = (await repo.query(window('t1'))).items
    expect(read?.details).toEqual({ a: 1 })
    if (read) {
      read.details = { a: 3 }
    }
    expect((await repo.query(window('t1'))).items[0]?.details).toEqual({ a: 1 })
  })

  it('never keeps metadata', async () => {
    const repo = make()
    await repo.create(entry({ metadata: { token: 'planted-token' } }))
    expect(JSON.stringify(await repo.query(window('t1')))).not.toContain('planted-token')
  })

  it('keeps the push reasons of an entry, which are counts and no token', async () => {
    const repo = make()
    await repo.create(entry({ channel: 'push', pushReasons: { token_unregistered: 2 } }))

    expect((await repo.query(window('t1'))).items[0]?.pushReasons).toEqual({
      token_unregistered: 2
    })
  })

  it.each([
    'maxEntriesPerTenant',
    'maxActivityPerTenant',
    'maxEntriesPlatform',
    'maxActivityPlatform',
    'maxTenants',
    'retentionSeconds'
  ] as const)('refuses %s when it is not a positive integer, by name', (field) => {
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      let caught: unknown
      try {
        new InMemoryNotificationLogRepository({ [field]: bad })
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'notification.invalid_query' })
      expect(detailsOf(caught)).toEqual({ field })
    }
  })

  it.each([
    'maxEntriesPerTenant',
    'maxActivityPerTenant',
    'maxEntriesPlatform',
    'maxActivityPlatform',
    'maxTenants',
    'retentionSeconds'
  ] as const)('refuses %s when it is not a number at all, by name', (field) => {
    for (const bad of ['5', null, {}, true]) {
      let caught: unknown
      try {
        untyped({ [field]: bad })
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ code: 'notification.invalid_query' })
      expect(detailsOf(caught)).toEqual({ field })
    }
  })

  it('takes the default for a bound given as undefined', async () => {
    const repo = untyped({ maxEntriesPerTenant: undefined, retentionSeconds: undefined })
    for (let i = 0; i < 1001; i += 1) {
      await repo.create(entry({ recipient: `r${i}` }))
    }
    const page = await repo.query({ ...window('t1'), limit: 100 })
    expect(page.items).toHaveLength(100)
    expect(page.items[0]?.recipient).toBe('r1000')
    let kept = 0
    for (let cursor: string | null | undefined = undefined; cursor !== null;) {
      const next = await repo.query({ ...window('t1'), ...(cursor ? { cursor } : {}) })
      kept += next.items.length
      cursor = next.nextCursor
    }
    expect(kept).toBe(1000)
  })

  it('keeps an entry whose metadata cannot be cloned, without the metadata', async () => {
    const repo = make()
    await repo.create(entry({ metadata: { callback: () => undefined } }))
    const page = await repo.query(window('t1'))
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).not.toHaveProperty('metadata')
  })

  describe('what it holds for a tenant that stopped writing', () => {
    const RETENTION_MS = 10_000

    function clocked(options: Record<string, unknown> = {}): {
      repo: InMemoryNotificationLogRepository
      advance: (ms: number) => void
    } {
      let now = NOW
      const repo = untyped({ retentionSeconds: 10, ...options, now: () => now })
      return {
        repo,
        advance: (ms) => {
          now += ms
        }
      }
    }

    it('lets go of a tenant list once a read finds it empty', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ timestamp: NOW }))
      advance(RETENTION_MS + 1)

      expect((await repo.query(window('t1'))).items).toEqual([])
      expect(heldKeys(repo)).not.toContain('delivery:t:t1')
    })

    it('does not count a tenant whose lists a read released against the tenant cap', async () => {
      const { repo } = clocked({ maxTenants: 2 })
      const lapsed = NOW - RETENTION_MS - 1
      await repo.create(entry({ tenantId: 'a', timestamp: lapsed }))
      await repo.create(entry({ tenantId: 'b' }))
      await repo.create(entry({ tenantId: 'a', timestamp: lapsed }))
      expect((await repo.query(window('a'))).items).toEqual([])
      await repo.create(entry({ tenantId: 'c' }))

      expect((await repo.query(window('b'))).items).toHaveLength(1)
      expect((await repo.query(window('c'))).items).toHaveLength(1)
    })

    it('holds only tenants that hold a list, within the cap, after every write, read, sweep and eviction', async () => {
      const { repo, advance } = clocked({ maxTenants: 3 })
      const lapsed = (): number => NOW - RETENTION_MS - 1
      const steps: Array<() => Promise<unknown>> = [
        () => repo.create(entry({ tenantId: 'a', timestamp: lapsed() })),
        () => repo.create(entry({ tenantId: 'b' })),
        () => repo.create(entry({ tenantId: 'a', timestamp: lapsed() })),
        () => repo.query(window('a')),
        () => repo.create(entry({ tenantId: 'a', channel: 'in_app', verb: 'sent' })),
        () => repo.create(entry({ tenantId: 'c' })),
        () => repo.create(entry({ tenantId: 'd' })),
        () => repo.query(window('a', 'activity')),
        () => repo.create(entry({ tenantId: 'b', timestamp: lapsed() })),
        () => repo.query(window('b')),
        () => Promise.resolve(advance(RETENTION_MS + 1)),
        () => repo.create(entry({ tenantId: 'e', timestamp: NOW + RETENTION_MS + 1 })),
        () => repo.query(window('d')),
        () => repo.create(entry({ tenantId: 'a', timestamp: NOW + RETENTION_MS + 1 })),
        () => repo.query(window('e'))
      ]
      for (const step of steps) {
        await step()
        expectCapToMatchLists(repo, 3)
      }
    })

    it('lets go of every lapsed list on the first write after the retention', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ tenantId: 't1', timestamp: NOW }))
      await repo.create(entry({ tenantId: 't2', verb: 'failed', channel: 'otp', timestamp: NOW }))
      advance(RETENTION_MS + 1)
      await repo.create(entry({ tenantId: 't3', timestamp: NOW + RETENTION_MS + 1 }))

      expect(heldKeys(repo).sort()).toEqual(['delivery:*', 'delivery:t:t3'])
    })

    it('lets go of the platform list of a class nothing wrote to since it lapsed', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ timestamp: NOW }))
      advance(RETENTION_MS + 1)
      await repo.create(
        entry({ channel: 'in_app', verb: 'sent', timestamp: NOW + RETENTION_MS + 1 })
      )

      expect(heldKeys(repo).sort()).toEqual(['activity:*', 'activity:t:t1'])
    })

    it('keeps a list whose entries are still inside the retention', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ tenantId: 't1', timestamp: NOW }))
      advance(RETENTION_MS)
      await repo.create(entry({ tenantId: 't2', timestamp: NOW + RETENTION_MS }))

      expect(heldKeys(repo)).toContain('delivery:t:t1')
    })

    it('sweeps at most once in a retention window', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ tenantId: 't1', timestamp: NOW }))
      advance(RETENTION_MS + 1)
      await repo.create(entry({ tenantId: 't2', timestamp: NOW + RETENTION_MS + 1 }))
      // Written already past the retention, so it is held until the next sweep releases it.
      await repo.create(entry({ tenantId: 't3', timestamp: NOW }))
      advance(1)
      await repo.create(entry({ tenantId: 't4', timestamp: NOW + RETENTION_MS + 2 }))

      expect(heldKeys(repo)).not.toContain('delivery:t:t1')
      expect(heldKeys(repo)).toContain('delivery:t:t3')
    })

    it('sweeps again once a whole retention window has passed since the last sweep', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ tenantId: 't1', timestamp: NOW }))
      await repo.create(entry({ tenantId: 't2', timestamp: NOW - RETENTION_MS - 1 }))
      advance(RETENTION_MS)
      await repo.create(entry({ tenantId: 't3', timestamp: NOW + RETENTION_MS }))

      expect(heldKeys(repo)).not.toContain('delivery:t:t2')
    })

    it('keeps in a list only what is still inside the retention once it has read it', async () => {
      const { repo, advance } = clocked()
      await repo.create(entry({ timestamp: NOW }))
      await repo.create(entry({ timestamp: NOW + 6_000 }))
      advance(RETENTION_MS + 1_000)
      await repo.query(window('t1'))

      expect(heldEntryCount(repo, 't1', 'delivery')).toBe(1)
    })
  })

  describe('the number of tenants it holds', () => {
    it('drops the tenant written least recently when one more arrives', async () => {
      const repo = make({ maxTenants: 2 })
      await repo.create(entry({ tenantId: 'a' }))
      await repo.create(entry({ tenantId: 'b' }))
      await repo.create(entry({ tenantId: 'c' }))

      expect((await repo.query(window('a'))).items).toEqual([])
      expect((await repo.query(window('b'))).items).toHaveLength(1)
      expect((await repo.query(window('c'))).items).toHaveLength(1)
    })

    it('counts a write as recent, so the tenant that wrote again stays', async () => {
      const repo = make({ maxTenants: 2 })
      await repo.create(entry({ tenantId: 'a' }))
      await repo.create(entry({ tenantId: 'b' }))
      await repo.create(entry({ tenantId: 'a' }))
      await repo.create(entry({ tenantId: 'c' }))

      expect((await repo.query(window('a'))).items).toHaveLength(2)
      expect((await repo.query(window('b'))).items).toEqual([])
    })

    it('drops both lists of the tenant and leaves the platform lists alone', async () => {
      const repo = make({ maxTenants: 1 })
      await repo.create(entry({ tenantId: 'a' }))
      await repo.create(entry({ tenantId: 'a', channel: 'in_app', verb: 'sent' }))
      await repo.create(entry({ tenantId: 'b' }))

      expect(heldKeys(repo).sort()).toEqual(['activity:*', 'delivery:*', 'delivery:t:b'])
      expect((await repo.query(window(null))).items).toHaveLength(2)
    })

    it('holds 1,000 tenants by default and drops the first of 1,001', async () => {
      const repo = make()
      for (let i = 0; i <= 1000; i += 1) {
        await repo.create(entry({ tenantId: `t${i}` }))
      }

      expect(heldKeys(repo).filter((key) => key.includes(':t:'))).toHaveLength(1000)
      expect((await repo.query(window('t0'))).items).toEqual([])
      expect((await repo.query(window('t1'))).items).toHaveLength(1)
    })
  })

  it('refuses a cursor that is not a sequence number it issued', async () => {
    const repo = make()
    for (const cursor of [
      '',
      '0',
      '-1',
      '01',
      '1.5',
      'x',
      '1e5',
      '12x',
      '9'.repeat(17),
      '9'.repeat(20)
    ]) {
      const caught = await repo.query({ ...window('t1'), cursor }).catch((error: unknown) => error)
      expect(caught).toMatchObject({ code: 'notification.invalid_query' })
      expect(detailsOf(caught)).toEqual({ field: 'cursor' })
    }
  })

  it('refuses a well-formed cursor above every sequence number it has assigned', async () => {
    const fresh = make()
    const written = make()
    // Each write takes one sequence number per list it joins: two writes, four numbers.
    await written.create(entry())
    await written.create(entry())
    const cases: [InMemoryNotificationLogRepository, string][] = [
      [fresh, '1'],
      [fresh, '999999'],
      [written, '5'],
      [written, '999999']
    ]
    for (const [repo, cursor] of cases) {
      const caught = await repo.query({ ...window('t1'), cursor }).catch((error: unknown) => error)
      expect(caught).toMatchObject({ code: 'notification.invalid_query' })
      expect(detailsOf(caught)).toEqual({ field: 'cursor' })
    }
    expect((await written.query({ ...window('t1'), cursor: '4' })).items).toHaveLength(1)
  })

  it('reads on from a cursor without repeating an entry', async () => {
    const repo = make()
    for (let index = 0; index < 3; index += 1) {
      await repo.create(entry({ timestamp: NOW + index }))
    }
    const first = await repo.query({ ...window('t1'), limit: 1 })
    const second = await repo.query({ ...window('t1'), limit: 5, cursor: first.nextCursor ?? '' })
    expect(second.items.map((item) => item.timestamp - NOW)).toEqual([1, 0])
    expect(second.nextCursor).toBeNull()
  })
})

describe('an ill-formed tenant id on a write', () => {
  const high = String.fromCharCode(0xd800)
  const low = String.fromCharCode(0xdc00)
  const stamped = (tenantId: string): NotificationLogEntry => ({
    timestamp: NOW,
    tenantId,
    channel: 'email',
    verb: 'sent',
    recipient: 'john@example.com',
    providerName: 'p'
  })

  it.each([[undefined], [7]])(
    'refuses %j, which is not a string, and keeps nothing',
    async (tenantId) => {
      const repo = make()
      const refusal = await repo.create(stamped(tenantId as never)).catch((error: unknown) => error)
      expect(refusal).toMatchObject({ code: 'notification.invalid_scope_identifier' })
      expect(detailsOf(refusal)).toEqual({
        boundary: 'NotificationLogWriter',
        parameter: 'tenantId',
        reason: `expected a string, received ${typeof tenantId}`
      })
      expect(heldKeys(repo)).toEqual([])
    }
  )

  it.each([
    ['a high surrogate', `a${high}`],
    ['a low surrogate', `a${low}`],
    ['a lone surrogate alone', high]
  ])('refuses %s and keeps nothing', async (_name, tenantId) => {
    const repo = make()
    const refusal = await repo.create(stamped(tenantId)).catch((error: unknown) => error)
    expect(refusal).toMatchObject({ code: 'notification.invalid_scope_identifier' })
    expect(detailsOf(refusal)).toEqual({
      boundary: 'NotificationLogWriter',
      parameter: 'tenantId',
      reason: 'is not well-formed UTF-16'
    })
    expect(JSON.stringify(refusal)).not.toContain(tenantId)
    expect(heldKeys(repo)).toEqual([])
  })

  it('still keeps a blank id', async () => {
    const repo = make()
    await repo.create(stamped(''))
    expect(heldKeys(repo)).not.toEqual([])
  })
})

describe('InMemoryNotificationLogRepository, the platform bucket', () => {
  const window = {
    entryClass: 'delivery',
    from: 0,
    to: NOW * 2,
    limit: 100
  } as const

  const entry = (patch: Partial<NotificationLogEntry>): NotificationLogEntry => ({
    timestamp: NOW,
    tenantId: 't1',
    channel: 'email',
    verb: 'sent',
    recipient: 'john@example.com',
    providerName: 'p',
    ...patch
  })

  it('should keep a null-tenant entry in the platform list alone', async () => {
    const repo = make()
    await repo.create(entry({ tenantId: null, purpose: 'own' }))
    await repo.create(entry({ tenantId: 't1', purpose: 'tenant' }))

    const platform = await repo.listPlatformEntries(window)
    const aggregate = await repo.query({ ...window, tenantId: null })
    const tenant = await repo.query({ ...window, tenantId: 't1' })

    expect(platform.items.map((item) => item.purpose)).toEqual(['own'])
    expect(aggregate.items.map((item) => item.purpose)).toEqual(['tenant'])
    expect(tenant.items.map((item) => item.purpose)).toEqual(['tenant'])
  })

  it('should not count the platform entry against a tenant, a tenant list or the tenant cap', async () => {
    const repo = make({ maxEntriesPerTenant: 1 })
    await repo.create(entry({ tenantId: 't1', purpose: 'held' }))
    await repo.create(entry({ tenantId: null, purpose: 'a' }))
    await repo.create(entry({ tenantId: null, purpose: 'b' }))

    const platform = await repo.listPlatformEntries(window)
    const tenant = await repo.query({ ...window, tenantId: 't1' })

    expect(platform.items.map((item) => item.purpose)).toEqual(['b'])
    expect(tenant.items.map((item) => item.purpose)).toEqual(['held'])
    expect(heldLists(repo).has('null')).toBe(false)
  })

  it('should answer a tenant named platform its own entries and not the platform ones', async () => {
    const repo = make()
    await repo.create(entry({ tenantId: null, purpose: 'own' }))
    await repo.create(entry({ tenantId: 'platform', purpose: 'named' }))

    expect((await repo.listPlatformEntries(window)).items.map((item) => item.purpose)).toEqual([
      'own'
    ])
    expect(
      (await repo.query({ ...window, tenantId: 'platform' })).items.map((item) => item.purpose)
    ).toEqual(['named'])
  })

  it('should drop a platform entry once its retention has passed', async () => {
    let now = NOW
    const repo = make({ now: () => now, retentionSeconds: 10 })
    await repo.create(entry({ tenantId: null }))
    now += 11_000

    expect((await repo.listPlatformEntries(window)).items).toEqual([])
  })

  it('should let go of the platform own list on the first write after its retention', async () => {
    let now = NOW
    const repo = make({ now: () => now, retentionSeconds: 10 })
    await repo.create(entry({ tenantId: null }))
    const held = (): number => {
      const own: unknown = Reflect.get(repo, 'own')
      if (!(own instanceof Map)) throw new Error('not a Map')
      return own.size
    }
    expect(held()).toBe(1)
    now += 11_000
    await repo.create(entry({ tenantId: 't1', timestamp: now }))

    expect(held()).toBe(0)
  })

  it('should refuse a platform read with a limit outside its bounds', async () => {
    await expect(make().listPlatformEntries({ ...window, limit: 0 })).rejects.toMatchObject({
      code: 'notification.invalid_query'
    })
  })
})

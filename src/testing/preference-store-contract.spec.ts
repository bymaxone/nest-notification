/**
 * @fileoverview Proves the preference store contract: the reference store passes every case, and a
 * store broken in one rule fails a case.
 * @layer test
 */

import type {
  INotificationPreferenceStore,
  PreferencesWrite,
  StoredPreferences
} from '../server/interfaces/notification-preference-store.interface'
import { InMemoryNotificationPreferenceStore } from '../server/preferences/in-memory-preference.store'

import { notificationPreferenceStoreContract } from './preference-store-contract'

type Overrides = Partial<INotificationPreferenceStore>

/** The reference store with one operation replaced. */
const broken = (
  replace: (inner: InMemoryNotificationPreferenceStore) => Overrides
): (() => INotificationPreferenceStore) => {
  return () => {
    const inner = new InMemoryNotificationPreferenceStore()
    return {
      name: 'broken',
      get: (tenantId, userId) => inner.get(tenantId, userId),
      set: (tenantId, userId, value, expected) => inner.set(tenantId, userId, value, expected),
      delete: (tenantId, userId) => inner.delete(tenantId, userId),
      ...replace(inner)
    }
  }
}

/** The names of the cases the store fails. */
const failures = async (factory: () => INotificationPreferenceStore): Promise<string[]> => {
  const failed: string[] = []
  for (const { name, run } of notificationPreferenceStoreContract(factory)) {
    await run().catch(() => failed.push(name))
  }
  return failed
}

type Operation = 'create' | 'update' | 'delete'
type Axis = 'tenant' | 'user'

/**
 * A store whose one operation also lands on the rows that differ from the target on one axis:
 * another tenant's row of the same user, or another user's row in the same tenant.
 */
const bleeding =
  (operation: Operation, axis: Axis) =>
  (inner: InMemoryNotificationPreferenceStore): Overrides => {
    const seen: Array<readonly [string, string]> = []
    const neighbours = (tenantId: string, userId: string): Array<readonly [string, string]> =>
      seen.filter(([t, u]) =>
        axis === 'tenant' ? t !== tenantId && u === userId : t === tenantId && u !== userId
      )
    return {
      set: async (tenantId, userId, value, expected) => {
        seen.push([tenantId, userId])
        if (operation === (expected === null ? 'create' : 'update')) {
          for (const [t, u] of neighbours(tenantId, userId)) {
            const row = await inner.get(t, u)
            if (row) await inner.set(t, u, value, row.version)
          }
        }
        return inner.set(tenantId, userId, value, expected)
      },
      delete: async (tenantId, userId) => {
        if (operation === 'delete') {
          for (const [t, u] of neighbours(tenantId, userId)) await inner.delete(t, u)
        }
        await inner.delete(tenantId, userId)
      }
    }
  }

/** A store of its own, with the rule under test as a parameter. */
const table = (options: {
  key?: (tenantId: string, userId: string) => string
  first?: () => number
  atomic?: boolean
}): (() => INotificationPreferenceStore) => {
  const { key = (t, u) => JSON.stringify([t, u]), atomic = true } = options
  let clock = 1000
  const first = options.first ?? (() => (clock += 1000))
  return () => {
    const rows = new Map<string, StoredPreferences>()
    return {
      name: 'table',
      get: async (t, u) => structuredClone(rows.get(key(t, u)) ?? null),
      set: async (t, u, value: PreferencesWrite, expected) => {
        const row = rows.get(key(t, u))
        if (!atomic) {
          await null
        }
        if (expected === null ? row !== undefined : row?.version !== expected) {
          return false
        }
        rows.set(key(t, u), { ...value, version: expected === null ? first() : expected + 1 })
        return true
      },
      delete: async (t, u) => {
        rows.delete(key(t, u))
      }
    }
  }
}

describe('notificationPreferenceStoreContract', () => {
  it('passes the in-memory reference store and a correct table', async () => {
    await expect(failures(() => new InMemoryNotificationPreferenceStore())).resolves.toEqual([])
    await expect(failures(table({}))).resolves.toEqual([])
  })

  it('holds a store without a conditional delete to no rule about it', async () => {
    const inner = new InMemoryNotificationPreferenceStore()
    const without = broken(() => ({}))()

    expect(without.deleteIfVersion).toBeUndefined()
    expect(inner.deleteIfVersion).toBeDefined()
    await expect(failures(() => without)).resolves.toEqual([])
  })

  it('fails a store that stops counting after the first replacement', async () => {
    const starts = new Map<string, number>()
    const failed = await failures(
      broken((inner) => ({
        get: async (tenantId, userId) => {
          const row = await inner.get(tenantId, userId)
          if (row === null) return null
          const key = JSON.stringify([tenantId, userId])
          const start = starts.get(key) ?? row.version
          starts.set(key, start)
          return { ...row, version: Math.min(row.version, start + 1) }
        }
      }))
    )

    expect(failed).toContain('adds exactly one to the version on every one of several writes')
  })

  it('fails a store that refuses a later write of the current version', async () => {
    let replaced = 0
    const failed = await failures(
      broken((inner) => ({
        set: async (tenantId, userId, value, expected) =>
          expected !== null && (replaced += 1) > 3
            ? false
            : inner.set(tenantId, userId, value, expected)
      }))
    )

    expect(failed).toContain('adds exactly one to the version on every one of several writes')
  })

  it('fails a store whose new rows restart at version 1', async () => {
    await expect(failures(table({ first: () => 1 }))).resolves.toContain(
      'never accepts a version of a deleted row on the recreated one'
    )
  })

  it('fails a store that checks the version and writes in two steps', async () => {
    const failed = await failures(table({ atomic: false }))

    expect(failed).toContain('lets exactly one of many concurrent creates win')
    expect(failed).toContain('lets exactly one of many concurrent writes of one version win')
  })

  it('fails a store keyed by the user alone', async () => {
    await expect(failures(table({ key: (_t, u) => u }))).resolves.toContain(
      'keeps tenants and users apart'
    )
  })

  it('fails a store that joins the scope with a delimiter', async () => {
    await expect(failures(table({ key: (t, u) => `${t}:${u}` }))).resolves.toContain(
      'does not join tenantId and userId into an ambiguous key'
    )
  })

  it('fails a store that ignores the expected version', async () => {
    const failed = await failures(
      broken((inner) => ({
        set: async (tenantId, userId, value) => {
          const row = await inner.get(tenantId, userId)
          return inner.set(tenantId, userId, value, row?.version ?? null)
        }
      }))
    )

    expect(failed).toContain('treats expectedVersion null as create-only')
    expect(failed).toContain('refuses a stale version and leaves the row alone')
    expect(failed).toContain('refuses a version where there is no row')
  })

  it.each<[Operation, Axis]>([
    ['create', 'tenant'],
    ['create', 'user'],
    ['update', 'tenant'],
    ['update', 'user'],
    ['delete', 'tenant'],
    ['delete', 'user']
  ])('fails a store whose %s reaches the row of another %s', async (operation, axis) => {
    await expect(failures(broken(bleeding(operation, axis)))).resolves.toContain(
      'keeps tenants and users apart'
    )
  })

  it.each<[string, (inner: InMemoryNotificationPreferenceStore) => Overrides, string]>([
    [
      'forgets the write',
      () => ({ get: async () => null }),
      'creates a row and reads it back with a positive version'
    ],
    [
      'answers a row nobody wrote',
      () => ({ get: async () => ({ overrides: {}, updatedAt: 0, version: 1 }) }),
      'answers null for a row nobody wrote, and deletes it without failing'
    ],
    [
      'does not delete',
      () => ({ delete: async () => undefined }),
      'never accepts a version of a deleted row on the recreated one'
    ]
  ])('fails a store that %s', async (_label, replace, name) => {
    await expect(failures(broken(replace))).resolves.toContain(name)
  })

  const NAMES = {
    absent: 'answers null for a row nobody wrote, and deletes it without failing',
    create: 'creates a row and reads it back with a positive version',
    createOnly: 'treats expectedVersion null as create-only',
    update: 'replaces the row under the current version and adds one to it',
    manyUpdates: 'adds exactly one to the version on every one of several writes',
    stale: 'refuses a stale version and leaves the row alone',
    updateAbsent: 'refuses a version where there is no row',
    recreate: 'never accepts a version of a deleted row on the recreated one',
    racedCreate: 'lets exactly one of many concurrent creates win',
    racedUpdate: 'lets exactly one of many concurrent writes of one version win',
    conditionalDelete: 'deletes the row only under the version it holds, when the store can',
    racedConditionalDelete: 'lets exactly one of many concurrent conditional deletes win',
    isolation: 'keeps tenants and users apart',
    boundaries: 'does not join tenantId and userId into an ambiguous key'
  }

  it('lists its cases in order', () => {
    const cases = notificationPreferenceStoreContract(
      () => new InMemoryNotificationPreferenceStore()
    )

    expect(cases.map(({ name }) => name)).toEqual(Object.values(NAMES))
  })

  it('gives each run its own rows, so a shared backend passes twice', async () => {
    const shared = new InMemoryNotificationPreferenceStore()

    await expect(failures(() => shared)).resolves.toEqual([])
    await expect(failures(() => shared)).resolves.toEqual([])
  })

  it('passes a store that answers its cells in another order', async () => {
    const reordered = broken((inner) => ({
      get: async (tenantId, userId) => {
        const row = await inner.get(tenantId, userId)
        if (!row) return null
        const overrides = Object.fromEntries(
          Object.entries(row.overrides).map(([key, cells]) => [
            key,
            Object.fromEntries(Object.entries(cells).reverse())
          ])
        )
        return { ...row, overrides }
      }
    }))

    await expect(failures(reordered)).resolves.toEqual([])
  })

  /** What each failing case reports, without the prefix every report carries. */
  const reports = async (
    factory: () => INotificationPreferenceStore
  ): Promise<Record<string, string>> => {
    const prefix = 'INotificationPreferenceStore contract violated: '
    const failed: Record<string, string> = {}
    for (const { name, run } of notificationPreferenceStoreContract(factory)) {
      await run().catch((error: Error) => {
        expect(error.message.startsWith(prefix)).toBe(true)
        failed[name] = error.message.slice(prefix.length)
      })
    }
    return failed
  }

  type Row = StoredPreferences | null
  type Replace = (inner: InMemoryNotificationPreferenceStore) => Overrides

  /** A store that changes what it answers for a row. */
  const answers =
    (change: (row: StoredPreferences) => Row): Replace =>
    (inner) => ({
      get: async (tenantId, userId) => {
        const row = await inner.get(tenantId, userId)
        return row ? change(row) : null
      }
    })

  /** A store that changes the cells it is given, on the writes `applies` picks. */
  const stores =
    (applies: (expected: number | null) => boolean, keeps: (value: boolean) => boolean): Replace =>
    (inner) => ({
      set: (tenantId, userId, value, expected) => {
        const overrides = Object.fromEntries(
          Object.entries(value.overrides).map(([key, cells]) => [
            key,
            Object.fromEntries(Object.entries(cells).filter(([, cell]) => keeps(cell as boolean)))
          ])
        )
        const written = applies(expected) ? { ...value, overrides } : value
        return inner.set(tenantId, userId, written, expected)
      }
    })

  /** A store that writes and then says it did not, on the writes `applies` picks. */
  const denies =
    (applies: (expected: number | null) => boolean): Replace =>
    (inner) => ({
      set: async (tenantId, userId, value, expected) => {
        const written = await inner.set(tenantId, userId, value, expected)
        return applies(expected) ? false : written
      }
    })

  /** A store that accepts the version `back` behind the one a deleted row last held. */
  const revives =
    (back: number): Replace =>
    (inner) => {
      let deleted = 0
      return {
        delete: async (tenantId, userId) => {
          deleted = (await inner.get(tenantId, userId))?.version ?? 0
          await inner.delete(tenantId, userId)
        },
        set: async (tenantId, userId, value, expected) =>
          deleted > 0 && expected === deleted - back
            ? true
            : inner.set(tenantId, userId, value, expected)
      }
    }

  /** A store whose write for a neighbour changes the target row as `change` says. */
  const reaches =
    (change: (row: StoredPreferences) => StoredPreferences): Replace =>
    (inner) => {
      let target: string | undefined
      let reached = false
      return {
        get: async (tenantId, userId) => {
          const row = await inner.get(tenantId, userId)
          return row && reached && target === `${tenantId} ${userId}` ? change(row) : row
        },
        set: (tenantId, userId, value, expected) => {
          target ??= `${tenantId} ${userId}`
          reached ||= target !== `${tenantId} ${userId}`
          return inner.set(tenantId, userId, value, expected)
        }
      }
    }

  /** A store whose delete for a neighbour marks the target row instead of leaving it. */
  const marksOnDelete: Replace = (inner) => {
    let target: string | undefined
    let marked = false
    return {
      get: async (tenantId, userId) => {
        const row = await inner.get(tenantId, userId)
        return row && marked && target === `${tenantId} ${userId}` ? { ...row, updatedAt: 9 } : row
      },
      set: (tenantId, userId, value, expected) => {
        target ??= `${tenantId} ${userId}`
        return inner.set(tenantId, userId, value, expected)
      },
      delete: (tenantId, userId) => {
        marked ||= target !== `${tenantId} ${userId}`
        return inner.delete(tenantId, userId)
      }
    }
  }

  const isCreate = (expected: number | null): boolean => expected === null
  const isUpdate = (expected: number | null): boolean => expected !== null

  it.each<
    [string, () => INotificationPreferenceStore, Partial<Record<keyof typeof NAMES, string>>]
  >([
    [
      'a store that loses every row',
      broken(() => ({ get: async () => null })),
      {
        manyUpdates: 'get answered null for a row that was written',
        create: 'get answered null for a row that was written',
        createOnly: 'get answered null for a row that was written',
        update: 'get answered null for a row that was written',
        stale: 'get answered null for a row that was written',
        recreate: 'get answered null for a row that was written',
        racedUpdate: 'get answered null for a row that was written',
        isolation: 'get answered null for a row that was written'
      }
    ],
    [
      'a store that answers a row nobody wrote',
      broken(() => ({ get: async () => ({ overrides: {}, updatedAt: 0, version: 1 }) })),
      {
        manyUpdates: 'a write with the current version was refused',
        absent: 'get answered a row nobody wrote',
        create: 'get did not answer what was written',
        createOnly: 'a refused create changed the row',
        update: 'a write with the current version was refused',
        stale: 'a refused write changed the row',
        updateAbsent: 'a refused write created a row',
        recreate: 'delete left the row',
        racedUpdate: 'of 25 concurrent writes exactly one must win',
        isolation: 'another tenant read the row',
        boundaries: 'two (tenantId, userId) splits of the same characters share a row'
      }
    ],
    [
      'a store that refuses every write',
      broken(() => ({ set: async () => false })),
      {
        manyUpdates: 'a create was refused',
        create: 'a create was refused',
        createOnly: 'a create was refused',
        update: 'a create was refused',
        stale: 'a create was refused',
        recreate: 'a create was refused',
        racedUpdate: 'a create was refused',
        isolation: 'a create was refused',
        racedCreate: 'of 25 concurrent creates exactly one must win'
      }
    ],
    [
      'a store whose versions start at 0',
      table({ first: () => 0 }),
      {
        create: 'a version must be a positive safe integer',
        recreate: 'a recreated row reused a version of the deleted one'
      }
    ],
    [
      'a store whose versions are fractions',
      table({ first: () => 1.5 }),
      {
        create: 'a version must be a positive safe integer',
        recreate: 'a recreated row reused a version of the deleted one'
      }
    ],
    [
      'a store whose new rows are all version 1000',
      table({ first: () => 1000 }),
      { recreate: 'a recreated row reused a version of the deleted one' }
    ],
    [
      'a store whose recreated row takes the next version',
      (() => {
        let issued = 999
        return table({ first: () => (issued += 1) })
      })(),
      { recreate: 'a recreated row reused a version of the deleted one' }
    ],
    [
      'a store that answers another time',
      broken(answers((row) => ({ ...row, updatedAt: 7 }))),
      {
        create: 'get did not answer what was written',
        createOnly: 'a refused create changed the row',
        isolation: 'a create for another tenant reached the row',
        update: 'a write must replace the overrides',
        stale: 'a refused write changed the row'
      }
    ],
    [
      'a store that drops the cells that are off',
      broken(stores(isCreate, (cell) => cell)),
      {
        create: 'get did not answer what was written',
        createOnly: 'a refused create changed the row',
        isolation: 'a create for another tenant reached the row'
      }
    ],
    [
      'a store that drops the cells that are on',
      broken(stores(isUpdate, (cell) => !cell)),
      { update: 'a write must replace the overrides', stale: 'a refused write changed the row' }
    ],
    [
      'a store that drops what is off on update',
      broken(stores(isUpdate, (cell) => cell)),
      { update: 'a write must replace the overrides', stale: 'a refused write changed the row' }
    ],
    [
      'a store that answers text for a boolean',
      broken(
        answers((row) => ({
          ...row,
          overrides: JSON.parse(JSON.stringify(row.overrides).replace(/(true|false)/g, '"$1"'))
        }))
      ),
      {
        create: 'get did not answer what was written',
        createOnly: 'a refused create changed the row',
        isolation: 'a create for another tenant reached the row',
        update: 'a write must replace the overrides',
        stale: 'a refused write changed the row'
      }
    ],
    [
      'a store that denies a create it made',
      broken(denies(isCreate)),
      {
        manyUpdates: 'a create was refused',
        create: 'a create was refused',
        createOnly: 'a create was refused',
        update: 'a create was refused',
        stale: 'a create was refused',
        recreate: 'a create was refused',
        racedUpdate: 'a create was refused',
        isolation: 'a create was refused',
        racedCreate: 'of 25 concurrent creates exactly one must win'
      }
    ],
    [
      'a store that denies an update it made',
      broken(denies(isUpdate)),
      {
        manyUpdates: 'a write with the current version was refused',
        update: 'a write with the current version was refused',
        racedUpdate: 'of 25 concurrent writes exactly one must win'
      }
    ],
    [
      'a store that replaces on create',
      broken((inner) => ({
        set: async (t, u, value, expected) => {
          const row = await inner.get(t, u)
          return inner.set(t, u, value, expected ?? row?.version ?? null)
        }
      })),
      { createOnly: 'expectedVersion null must write only when there is no row' }
    ],
    [
      'a store that writes what it refuses',
      broken((inner) => ({
        set: async (t, u, value, expected) => {
          if (await inner.set(t, u, value, expected)) return true
          const row = await inner.get(t, u)
          await inner.set(t, u, value, row?.version ?? null)
          return false
        }
      })),
      {
        createOnly: 'a refused create changed the row',
        stale: 'a refused write changed the row',
        updateAbsent: 'a refused write created a row'
      }
    ],
    [
      'a store that adds two to a version',
      broken(
        answers((row) => ({ ...row, version: row.version + (row.updatedAt === 2000 ? 1 : 0) }))
      ),
      {
        update: 'a write must add one to the version',
        manyUpdates: 'every write must add one to the version'
      }
    ],
    [
      'a store that does not delete',
      broken(() => ({ delete: async () => undefined })),
      { recreate: 'delete left the row' }
    ],
    [
      'a store that revives the version before a delete',
      broken(revives(1)),
      { recreate: 'a version of a deleted row was accepted by the recreated one' }
    ],
    [
      'a store that revives the last version of a delete',
      broken(revives(0)),
      { recreate: 'a version of a deleted row was accepted by the recreated one' }
    ],
    [
      'a store that checks and writes in two steps',
      table({ atomic: false }),
      {
        racedCreate: 'of 25 concurrent creates exactly one must win',
        racedUpdate: 'of 25 concurrent writes exactly one must win'
      }
    ],
    [
      'a store keyed by the user alone',
      table({ key: (_t, u) => u }),
      { isolation: 'another tenant read the row' }
    ],
    [
      'a store keyed by the tenant alone',
      table({ key: (t) => t }),
      { isolation: 'another user read the row' }
    ],
    [
      'a store that claims a write it did not make',
      broken((inner) => ({
        set: async (t, u, value, expected) =>
          (await inner.set(t, u, value, expected)) || expected !== null
      })),
      {
        stale: 'a write with a stale version was accepted',
        updateAbsent: 'a write expecting a version was accepted where there is no row',
        racedUpdate: 'of 25 concurrent writes exactly one must win',
        recreate: 'a version of a deleted row was accepted by the recreated one'
      }
    ],
    [
      'a store whose neighbour delete removes the row',
      broken(bleeding('delete', 'tenant')),
      { isolation: 'a delete for another tenant reached the row' }
    ],
    [
      'a store whose neighbour write moves the version of the row',
      broken(reaches((row) => ({ ...row, version: row.version + 1 }))),
      { isolation: 'a create for another tenant reached the row' }
    ],
    [
      'a store whose neighbour write changes the content of the row',
      broken(reaches((row) => ({ ...row, updatedAt: 9 }))),
      { isolation: 'a create for another tenant reached the row' }
    ],
    [
      'a store whose neighbour delete marks the row',
      broken(marksOnDelete),
      { isolation: 'a delete for another tenant reached the row' }
    ],
    [
      'a store whose neighbour update reaches the row',
      broken(bleeding('update', 'tenant')),
      { isolation: 'an update for another tenant reached the row' }
    ],
    [
      'a store whose conditional delete ignores the version',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId) => {
          const had = (await inner.get(tenantId, userId)) !== null
          await inner.delete(tenantId, userId)
          return had
        }
      })),
      {
        conditionalDelete: 'a conditional delete accepted a version the row had moved past',
        racedConditionalDelete: 'of 25 concurrent conditional deletes exactly one must win'
      }
    ],
    [
      'a store whose conditional delete answers true for a row nobody wrote',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) => {
          await inner.deleteIfVersion(tenantId, userId, version)
          return true
        }
      })),
      {
        conditionalDelete: 'a conditional delete of a row nobody wrote answered true',
        racedConditionalDelete: 'of 25 concurrent conditional deletes exactly one must win'
      }
    ],
    [
      'a store whose conditional delete refuses the version the row holds',
      broken(() => ({ deleteIfVersion: async () => false })),
      {
        conditionalDelete: 'a conditional delete refused the version the row holds',
        racedConditionalDelete: 'of 25 concurrent conditional deletes exactly one must win'
      }
    ],
    [
      'a store whose refused conditional delete rewrites the row',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) => {
          const row = await inner.get(tenantId, userId)
          if (row && row.version !== version) await inner.set(tenantId, userId, row, row.version)
          return inner.deleteIfVersion(tenantId, userId, version)
        }
      })),
      { conditionalDelete: 'a refused conditional delete changed the row' }
    ],
    [
      'a store whose conditional delete removes a neighbour',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) => {
          await inner.delete(`${tenantId.replace(/_a$/u, '_b')}`, userId)
          await inner.delete(tenantId, `${userId.replace(/_a$/u, '_b')}`)
          return inner.deleteIfVersion(tenantId, userId, version)
        }
      })),
      { conditionalDelete: 'a conditional delete reached a neighbour' }
    ],
    [
      'a store whose conditional delete is not atomic',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) => {
          const holds = (await inner.get(tenantId, userId))?.version === version
          if (holds) await inner.delete(tenantId, userId)
          return holds
        }
      })),
      {
        racedConditionalDelete: 'of 25 concurrent conditional deletes exactly one must win'
      }
    ],
    [
      'a store whose conditional delete takes the version of a deleted row',
      broken((inner) => {
        let deleted = 0
        return {
          deleteIfVersion: async (tenantId, userId, version) => {
            const row = await inner.get(tenantId, userId)
            if (row === null || (row.version !== version && version !== deleted)) return false
            deleted = row.version
            await inner.delete(tenantId, userId)
            return true
          }
        }
      }),
      {
        conditionalDelete: 'a version of a deleted row removed the recreated one',
        racedConditionalDelete: 'of 25 concurrent conditional deletes exactly one must win'
      }
    ],
    [
      'a store that joins the scope',
      table({ key: (t, u) => `${t}:${u}` }),
      { boundaries: 'two (tenantId, userId) splits of the same characters share a row' }
    ]
  ])('reports exactly what %s breaks', async (_label, factory, expected) => {
    const named = Object.fromEntries(
      Object.entries(expected).map(([key, message]) => [NAMES[key as keyof typeof NAMES], message])
    )

    await expect(reports(factory)).resolves.toEqual(named)
  })
})

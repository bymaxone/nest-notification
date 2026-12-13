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
})

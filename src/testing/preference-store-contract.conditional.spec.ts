/**
 * @fileoverview Holds the conditional delete of the preference store contract to its rules: a store
 * broken in one of them fails the case that names it.
 * @layer test
 */

import type {
  INotificationPreferenceStore,
  StoredPreferences
} from '../server/interfaces/notification-preference-store.interface'
import { InMemoryNotificationPreferenceStore } from '../server/preferences/in-memory-preference.store'

import { notificationPreferenceStoreContract } from './preference-store-contract'

const CASES = {
  conditionalDelete: 'deletes the row only under the version it holds, when the store can',
  racedConditionalDelete: 'lets exactly one of many concurrent conditional deletes win'
}

/** The reference store with one operation replaced. */
const broken = (
  replace: (inner: InMemoryNotificationPreferenceStore) => Partial<INotificationPreferenceStore>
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

/** A store of its own that deletes under a version, with how it numbers new rows as the parameter. */
const versioned = (options: {
  first?: () => number
  reuseDeleted?: boolean
}): (() => INotificationPreferenceStore) => {
  const { reuseDeleted = false } = options
  let clock = 1000
  const first = options.first ?? (() => (clock += 1000))
  return () => {
    const rows = new Map<string, StoredPreferences>()
    let removed: number | undefined
    const key = (t: string, u: string): string => JSON.stringify([t, u])
    return {
      name: 'versioned',
      get: async (t, u) => structuredClone(rows.get(key(t, u)) ?? null),
      set: async (t, u, value, expected) => {
        const row = rows.get(key(t, u))
        if (expected === null ? row !== undefined : row?.version !== expected) {
          return false
        }
        const created = reuseDeleted ? (removed ?? first()) : first()
        rows.set(key(t, u), { ...value, version: expected === null ? created : expected + 1 })
        return true
      },
      delete: async (t, u) => {
        rows.delete(key(t, u))
      },
      deleteIfVersion: async (t, u, version) => {
        const held = rows.get(key(t, u))?.version === version
        if (held) {
          removed = version
          rows.delete(key(t, u))
        }
        return held
      }
    }
  }
}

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

describe('notificationPreferenceStoreContract conditional delete', () => {
  it.each<
    [string, () => INotificationPreferenceStore, Partial<Record<keyof typeof CASES, string>>]
  >([
    [
      'a store whose refused conditional delete moves the stamp of the row',
      broken((inner) => {
        let refused = false
        return {
          get: async (tenantId, userId) => {
            const row = await inner.get(tenantId, userId)
            return refused && row ? { ...row, updatedAt: row.updatedAt + 1 } : row
          },
          deleteIfVersion: async (tenantId, userId, version) => {
            const removed = await inner.deleteIfVersion(tenantId, userId, version)
            refused = refused || !removed
            return removed
          }
        }
      }),
      { conditionalDelete: 'a refused conditional delete changed the row' }
    ],
    [
      'a store whose conditional delete answers true and leaves the row',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) =>
          (await inner.get(tenantId, userId))?.version === version
      })),
      {
        conditionalDelete: 'a conditional delete left the row',
        racedConditionalDelete: 'of 25 concurrent conditional deletes exactly one must win'
      }
    ],
    [
      'a store whose conditional delete removes the row of a neighbour tenant',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) => {
          await inner.delete(tenantId.replace(/_a$/u, '_b'), userId)
          return inner.deleteIfVersion(tenantId, userId, version)
        }
      })),
      { conditionalDelete: 'a conditional delete reached a neighbour' }
    ],
    [
      'a store whose conditional delete removes the row of a neighbour user',
      broken((inner) => ({
        deleteIfVersion: async (tenantId, userId, version) => {
          await inner.delete(tenantId, userId.replace(/_a$/u, '_b'))
          return inner.deleteIfVersion(tenantId, userId, version)
        }
      })),
      { conditionalDelete: 'a conditional delete reached a neighbour' }
    ],
    [
      'a store whose conditional delete answers true again for a version it removed',
      broken((inner) => {
        let removed: number | undefined
        return {
          deleteIfVersion: async (tenantId, userId, version) => {
            if (version === removed) return true
            const done = await inner.deleteIfVersion(tenantId, userId, version)
            if (done) removed = version
            return done
          }
        }
      }),
      { conditionalDelete: 'a second delete answered true' }
    ],
    [
      'a store whose new rows are all version 1000, with a conditional delete',
      versioned({ first: () => 1000 }),
      { conditionalDelete: 'a recreated row reused a version of the deleted one' }
    ],
    [
      'a store whose recreated row takes the version of the deleted one, with a conditional delete',
      versioned({ reuseDeleted: true }),
      { conditionalDelete: 'a recreated row reused a version of the deleted one' }
    ]
  ])('reports exactly what %s breaks', async (_label, factory, expected) => {
    const named: Record<string, string> = {}
    for (const [key, message] of Object.entries(expected)) {
      named[CASES[key as keyof typeof CASES]] = message
    }
    const recreate = 'never accepts a version of a deleted row on the recreated one'
    const failed = await reports(factory)
    delete failed[recreate]
    for (const name of Object.keys(failed)) {
      expect(Object.values(CASES)).toContain(name)
    }

    expect(failed).toEqual(named)
  })
})

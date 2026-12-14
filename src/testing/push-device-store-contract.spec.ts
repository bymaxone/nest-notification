/**
 * @fileoverview Proves the device store contract: the reference store passes every case, and a
 * store broken in one rule fails the case that holds it.
 * @layer test
 */

import { InMemoryPushDeviceStore } from '../server/push/in-memory-push-device.store'
import type { IPushDeviceStore, PushDevice } from '../server/interfaces/push-device-store.interface'

import { pushDeviceStoreContract } from './push-device-store-contract'

/** The reference store with operations replaced. */
const broken = (
  replace: (inner: InMemoryPushDeviceStore) => Partial<IPushDeviceStore>
): (() => IPushDeviceStore) => {
  return () => {
    const inner = new InMemoryPushDeviceStore()
    return {
      name: 'broken',
      upsert: (device, max) => inner.upsert(device, max),
      remove: (tenantId, userId, token) => inner.remove(tenantId, userId, token),
      removeMany: (tenantId, tokens) => inner.removeMany(tenantId, tokens),
      listByUser: (tenantId, userId) => inner.listByUser(tenantId, userId),
      countByUser: (tenantId, userId) => inner.countByUser(tenantId, userId),
      countByTenant: (tenantId) => inner.countByTenant(tenantId),
      countAll: () => inner.countAll(),
      ...replace(inner)
    }
  }
}

/** The names of the cases the store fails. */
const failures = async (factory: () => IPushDeviceStore): Promise<string[]> => {
  const failed: string[] = []
  for (const { name, run } of pushDeviceStoreContract(factory)) {
    await run().catch((error: Error) => {
      expect(error.message).toMatch(/^IPushDeviceStore contract violated: /)
      failed.push(name)
    })
  }
  return failed
}

/** A store that changes what it lists. */
const listing = (change: (held: PushDevice) => PushDevice) =>
  broken((inner) => ({
    listByUser: async (tenantId, userId) => (await inner.listByUser(tenantId, userId)).map(change)
  }))

const STORED = 'answers a device as it was stored, with and without a label'
const REFRESH = 'refreshes a token its user already holds and keeps when it was registered'
const MOVE = 'moves a token to the user who registers it, as a new registration'
const EVICT = 'removes the oldest seen device of a user past the bound'
const RACE = 'holds the bound when registrations race'
const REMOVE = 'removes a token only for the user who holds it'
const MANY = 'removes many tokens of one tenant whoever holds them'
const COUNTS = 'counts the devices of a user, of a tenant and of all tenants'

describe('pushDeviceStoreContract', () => {
  // The reference store is the baseline every broken store is measured against.
  it('should pass the in-memory store', async () => {
    await expect(failures(() => new InMemoryPushDeviceStore())).resolves.toEqual([])
    expect(pushDeviceStoreContract(() => new InMemoryPushDeviceStore())).toHaveLength(12)
  })

  // Each defect is caught by the case that states its rule.
  it.each<[string, () => IPushDeviceStore, string[]]>([
    ['drops the label', listing((held) => ({ ...held, label: undefined as never })), [STORED]],
    [
      'calls every upsert new',
      broken((inner) => ({
        upsert: async (device, max) => {
          await inner.upsert(device, max)
          return { isNew: true }
        }
      })),
      [REFRESH]
    ],
    [
      'resets registeredAt on a refresh',
      listing((held) => ({ ...held, registeredAt: held.lastSeenAt })),
      [REFRESH]
    ],
    [
      'calls a moved token not new',
      broken((inner) => {
        const seen = new Set<string>()
        return {
          upsert: async (device, max) => {
            const key = `${device.tenantId} ${device.token}`
            const answer = await inner.upsert(device, max)
            const isNew = seen.has(key) ? false : answer.isNew
            seen.add(key)
            return { isNew }
          }
        }
      }),
      [MOVE]
    ],
    [
      'never evicts',
      broken((inner) => ({ upsert: (device) => inner.upsert(device, 1000) })),
      [EVICT, RACE]
    ],
    [
      'removes without an owner',
      broken((inner) => ({
        remove: async (tenantId, _userId, token) =>
          (await inner.removeMany(tenantId, [token])) === 1
      })),
      [REMOVE]
    ],
    [
      'counts the tokens it was given',
      broken((inner) => ({
        removeMany: async (tenantId, tokens) => {
          await inner.removeMany(tenantId, tokens)
          return tokens.length
        }
      })),
      [MANY]
    ],
    ['counts nothing in all', broken(() => ({ countAll: async () => 0 })), [COUNTS]]
  ])('should fail a store that %s', async (_defect, factory, expected) => {
    expect(await failures(factory)).toEqual(expect.arrayContaining(expected))
  })
})

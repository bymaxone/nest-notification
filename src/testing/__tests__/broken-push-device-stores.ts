/**
 * @fileoverview Builders of device stores broken in one rule, for the contract's own tests.
 * @layer test
 */

import type {
  IPushDeviceStore,
  PushDevice,
  PushDeviceUpsert
} from '../../server/interfaces/push-device-store.interface'
import { InMemoryPushDeviceStore } from '../../server/push/in-memory-push-device.store'
import { pushDeviceStoreContract } from '../push-device-store-contract'

type Replace = (inner: InMemoryPushDeviceStore) => Partial<IPushDeviceStore>

/** Builds one store. */
type Factory = () => IPushDeviceStore

/** The reference store with operations replaced. */
export const broken = (replace: Replace): Factory => {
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

/** The cases the store fails, each with what it said. */
export const failures = async (factory: Factory): Promise<Array<[string, string]>> => {
  const failed: Array<[string, string]> = []
  for (const { name, run } of pushDeviceStoreContract(factory)) {
    await run().catch((error: Error) => failed.push([name, error.message]))
  }
  return failed
}

/** A store that changes what it lists. */
export const listing = (change: (held: PushDevice[], userId: string) => PushDevice[]): Factory =>
  broken((inner) => ({
    listByUser: async (tenantId, userId) => change(await inner.listByUser(tenantId, userId), userId)
  }))

/** Changes one device of the only list that holds both a `Phone` and a `web` device. */
export const inPair = (token: string, change: Record<string, unknown>): Factory =>
  listing((held) => {
    const isPair = held.some((d) => d.label === 'Phone') && held.some((d) => d.platform === 'web')
    return isPair ? held.map((d) => (d.token === token ? { ...d, ...change } : d)) : held
  })

/** Changes the only list of one `android` device: a token registered again. */
export const refreshed = (change: (held: PushDevice) => PushDevice[]): Factory =>
  listing((held) => (held.length === 1 && held[0]?.platform === 'android' ? change(held[0]) : held))

/**
 * A predicate, true for the registration that moves a token `gap` milliseconds after it was first
 * seen: each case that moves a token does it at its own gap.
 */
export const movesAt = (gap: number): ((device: PushDevice) => boolean) => {
  const first = new Map<string, PushDevice>()
  return (device) => {
    const key = JSON.stringify([device.tenantId, device.token])
    const held = first.get(key)
    first.set(key, held ?? device)
    return (
      held !== undefined &&
      held.userId !== device.userId &&
      device.lastSeenAt - held.lastSeenAt === gap
    )
  }
}

/** A store that lists something else once it has removed a token. */
export const listingAfterRemoval = (
  change: (held: PushDevice[], isRemover: boolean) => PushDevice[]
): Factory =>
  broken((inner) => {
    let remover: string | undefined
    return {
      remove: async (tenantId, userId, token): Promise<boolean> => {
        const isRemoved = await inner.remove(tenantId, userId, token)
        if (isRemoved) remover = userId
        return isRemoved
      },
      listByUser: async (tenantId, userId): Promise<PushDevice[]> => {
        const held = await inner.listByUser(tenantId, userId)
        return remover === undefined ? held : change(held, userId === remover)
      }
    }
  })

/** A store whose upsert answers another `isNew` when `when` holds. */
export const answering = (when: (device: PushDevice) => boolean, isNew: boolean): Factory =>
  broken((inner) => ({
    upsert: async (device, max): Promise<PushDeviceUpsert> => {
      const answer = await inner.upsert(device, max)
      return when(device) ? { isNew } : answer
    }
  }))

/** A store that counts one device too many for a tenant that registered such a device. */
export const overcounting = (when: (device: PushDevice, max: number) => boolean): Factory =>
  broken((inner) => {
    const marked = new Set<string>()
    return {
      upsert: (device, max): Promise<PushDeviceUpsert> => {
        if (when(device, max)) marked.add(device.tenantId)
        return inner.upsert(device, max)
      },
      countByTenant: async (tenantId) =>
        (await inner.countByTenant(tenantId)) + (marked.has(tenantId) ? 1 : 0)
    }
  })

/** A store that answers `true` for a removal it did not make, when `when` holds. */
export const claiming = (
  when: (tenantId: string, userId: string, holder: string | undefined) => boolean
): Factory =>
  broken((inner) => {
    const holders = new Map<string, string>()
    return {
      upsert: (device, max): Promise<PushDeviceUpsert> => {
        holders.set(device.tenantId, device.userId)
        return inner.upsert(device, max)
      },
      remove: async (tenantId, userId, token) =>
        (await inner.remove(tenantId, userId, token)) ||
        when(tenantId, userId, holders.get(tenantId))
    }
  })

/** A store whose `removeMany` answers or does something else. */
export const removingMany = (
  change: (
    inner: InMemoryPushDeviceStore,
    tenantId: string,
    tokens: readonly string[],
    tenants: readonly string[]
  ) => Promise<number>
): Factory =>
  broken((inner) => {
    const tenants: string[] = []
    return {
      upsert: (device, max): Promise<PushDeviceUpsert> => {
        tenants.push(device.tenantId)
        return inner.upsert(device, max)
      },
      removeMany: (tenantId, tokens) => change(inner, tenantId, tokens, tenants)
    }
  })

/** A store that is wrong only once a second tenant has registered the token `c`. */
export const counting = (
  replace: (inner: InMemoryPushDeviceStore, isOn: () => boolean) => Partial<IPushDeviceStore>
): Factory =>
  broken((inner) => {
    let first: string | undefined
    let isOn = false
    return {
      upsert: (device, max): Promise<PushDeviceUpsert> => {
        first ??= device.tenantId
        isOn ||= device.token === 'c' && device.tenantId !== first
        return inner.upsert(device, max)
      },
      ...replace(inner, () => isOn)
    }
  })

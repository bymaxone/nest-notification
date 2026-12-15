/**
 * @fileoverview The store port of the push device registry.
 * @layer domain
 */

import type { PushPlatform } from '../../shared/types/push.types'

/** One registered device, as stored. The token is a credential: never log or echo it. */
export interface PushDevice {
  tenantId: string
  userId: string
  token: string
  platform: PushPlatform
  label?: string
  /** When the current owner registered the token, in epoch milliseconds. */
  registeredAt: number
  /** When the token was last registered again, in epoch milliseconds. */
  lastSeenAt: number
}

/** What `upsert` did. */
export interface PushDeviceUpsert {
  /** `false` when this user already held the token. */
  isNew: boolean
}

/**
 * Persistence of the registry, one record per `(tenantId, token)`. No method reaches across
 * tenants but `countAll`. A `label` that was not given is absent in the answer, not `null`.
 * `pushDeviceStoreContract` in `./testing` checks these rules.
 */
export interface IPushDeviceStore {
  /** The store's name, used in errors. */
  readonly name: string
  /**
   * Stores a device in one atomic step. A token the same user already holds is refreshed and keeps
   * its `registeredAt`. A token another user of the tenant holds moves to this one. The user is
   * left with at most `maxDevices`, this one included: the oldest by `lastSeenAt` are removed.
   * A store refuses, and writes nothing for, a token over 256 characters, a `registeredAt` or
   * `lastSeenAt` that is not finite, a label over 64 characters and a `maxDevices` outside 1 to 100.
   */
  upsert(device: PushDevice, maxDevices: number): Promise<PushDeviceUpsert>
  /** Removes the token if this user holds it, and answers whether it did. */
  remove(tenantId: string, userId: string, token: string): Promise<boolean>
  /**
   * Removes the tokens whoever holds them in the tenant, and answers how many there were. A store
   * refuses more than 500 tokens in one call.
   */
  removeMany(tenantId: string, tokens: readonly string[]): Promise<number>
  /** Every device of the user, in any order. */
  listByUser(tenantId: string, userId: string): Promise<PushDevice[]>
  /** How many devices the user holds. */
  countByUser(tenantId: string, userId: string): Promise<number>
  /** How many devices the tenant holds. */
  countByTenant(tenantId: string): Promise<number>
  /** How many devices the store holds, across tenants. A store may answer an approximate total. */
  countAll(): Promise<number>
}

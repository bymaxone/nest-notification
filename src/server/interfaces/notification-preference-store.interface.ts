/**
 * @fileoverview The store port of the per-user notification preferences.
 * @layer domain
 */

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'

/** What a user has set. */
export interface StoredPreferences {
  /**
   * By event key, the channels the user set, as set. An entry for an event or a channel the
   * catalogue does not know is kept and ignored while unknown.
   */
  overrides: Record<string, Partial<Record<PreferenceChannel, boolean>>>
  /** Assigned by the store, for optimistic concurrency. A positive safe integer. */
  version: number
  /** When the row was last written, in epoch milliseconds. */
  updatedAt: number
}

/** What a write carries: the store assigns the version. */
export type PreferencesWrite = Omit<StoredPreferences, 'version'>

/**
 * Persistence of the preferences, one row per `(tenantId, userId)`.
 *
 * `set` is an atomic compare-and-set: with `expectedVersion` `null` it writes only when there is no
 * row, otherwise only when the row holds that version. The store assigns the version: a new row
 * takes its creation time in microseconds from the store's own clock, so that a version of a
 * deleted row is never accepted by the one that replaces it, and each later write adds one.
 * `notificationPreferenceStoreContract` in `./testing` checks these rules.
 */
export interface INotificationPreferenceStore {
  /** The store's name, used in errors. */
  readonly name: string
  /** The row, or `null` when the user has none. */
  get(tenantId: string, userId: string): Promise<StoredPreferences | null>
  /** Writes the row when `expectedVersion` holds, and answers whether it did. */
  set(
    tenantId: string,
    userId: string,
    value: PreferencesWrite,
    expectedVersion: number | null
  ): Promise<boolean>
  /** Removes the row. Idempotent. */
  delete(tenantId: string, userId: string): Promise<void>
  /**
   * Removes the row only when it holds `version`, and answers whether it did: an atomic
   * compare-and-delete, the removal that `set` is the write of.
   *
   * Optional. `reset` uses it to audit exactly the row it removed. A store without it is removed
   * with `delete`, and an `update` that completes between `reset` reading the row and deleting it
   * is removed without an audit entry: a known limit, closed by implementing this method.
   */
  deleteIfVersion?(tenantId: string, userId: string, version: number): Promise<boolean>
}

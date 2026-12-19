/**
 * @fileoverview Process-local preference store for development and tests.
 * @layer infrastructure
 */

import { Injectable } from '@nestjs/common'

import type {
  INotificationPreferenceStore,
  PreferencesWrite,
  StoredPreferences
} from '../interfaces/notification-preference-store.interface'
import { hashTenantRecipient } from '../utils/hash'
import { assertIdentifies } from '../utils/tenant-scope'

const MICROSECONDS_PER_MILLISECOND = 1000

/**
 * Preference store held in this process. Rows are lost on restart and not shared between instances:
 * use {@link RedisNotificationPreferenceStore} or a database store in production.
 */
@Injectable()
export class InMemoryNotificationPreferenceStore implements INotificationPreferenceStore {
  readonly name = 'memory'
  private readonly rows = new Map<string, StoredPreferences>()
  /** The highest version this store has issued: a new row starts above it even when the clock has not moved. */
  private highest = 0

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   * @returns A copy of the row, or `null`.
   */
  async get(tenantId: string, userId: string): Promise<StoredPreferences | null> {
    const row = this.rows.get(this.key(tenantId, userId))
    return row === undefined ? null : structuredClone(row)
  }

  /**
   * Compare-and-set with no await inside, which is what makes it atomic.
   *
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   * @param value - The row to write.
   * @param expectedVersion - The version the row must hold, or `null` for no row.
   * @returns Whether the row was written.
   */
  async set(
    tenantId: string,
    userId: string,
    value: PreferencesWrite,
    expectedVersion: number | null
  ): Promise<boolean> {
    const key = this.key(tenantId, userId)
    const row = this.rows.get(key)
    const holds = expectedVersion === null ? row === undefined : row?.version === expectedVersion
    if (!holds) {
      return false
    }
    const version =
      expectedVersion === null
        ? Math.max(Date.now() * MICROSECONDS_PER_MILLISECOND, this.highest + 1)
        : expectedVersion + 1
    this.highest = Math.max(this.highest, version)
    const { overrides, updatedAt } = value
    this.rows.set(key, { overrides: structuredClone(overrides), updatedAt, version })
    return true
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   */
  async delete(tenantId: string, userId: string): Promise<void> {
    this.rows.delete(this.key(tenantId, userId))
  }

  /**
   * Compare-and-delete with no await inside, which is what makes it atomic.
   *
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   * @param version - The version the row must hold.
   * @returns Whether the row was removed.
   */
  async deleteIfVersion(tenantId: string, userId: string, version: number): Promise<boolean> {
    const key = this.key(tenantId, userId)
    return this.rows.get(key)?.version === version && this.rows.delete(key)
  }

  private key(tenantId: string, userId: string): string {
    assertIdentifies('InMemoryNotificationPreferenceStore', 'userId', userId)
    return hashTenantRecipient(tenantId, userId)
  }
}

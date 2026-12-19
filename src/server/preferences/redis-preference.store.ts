/**
 * @fileoverview Redis-backed preference store: one hash per user, written by one Lua script.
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

// Read from the global once, when the module loads.
const stringify = JSON.stringify
const parse = JSON.parse

/** The slim Redis surface {@link RedisNotificationPreferenceStore} relies on (ioredis fits it). */
export interface RedisPreferenceLike {
  del(key: string): Promise<number>
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>
}

/** Construction options for {@link RedisNotificationPreferenceStore}. */
export interface RedisNotificationPreferenceStoreOptions {
  /** ioredis (or structurally compatible) client supplied by the consumer. */
  redisClient: RedisPreferenceLike
  /** Key namespace prefix. Default: `'notification'`. */
  namespace?: string
}

const GET_LUA = `return redis.call('HMGET', KEYS[1], 'version', 'data')`

// The version is compared and written as text, and never passes through `cjson`, which keeps 14
// significant digits where a version has 16. `replicate_commands` lets Redis before 7 write after
// `TIME`.
const SET_LUA = `
  if redis.replicate_commands then redis.replicate_commands() end
  local current = redis.call('HGET', KEYS[1], 'version')
  local version
  if ARGV[1] == '' then
    if current then return 0 end
    local now = redis.call('TIME')
    version = tonumber(now[1]) * 1000000 + tonumber(now[2])
  else
    if current ~= ARGV[1] then return 0 end
    version = tonumber(current) + 1
  end
  redis.call('HSET', KEYS[1], 'version', string.format('%.0f', version), 'data', ARGV[2])
  return 1
`

// The version is compared as text, for the reason `SET_LUA` gives.
const DELETE_IF_LUA = `
  if redis.call('HGET', KEYS[1], 'version') ~= ARGV[1] then return 0 end
  redis.call('DEL', KEYS[1])
  return 1
`

/** The stored body. The parser's own message quotes the data, so it is replaced. */
function bodyOf(data: string): Omit<StoredPreferences, 'version'> {
  try {
    return parse(data) as Omit<StoredPreferences, 'version'>
  } catch {
    throw new SyntaxError('The stored preferences are not valid JSON')
  }
}

/**
 * Preference store over Redis. The keys have no expiry: run the instance with
 * `maxmemory-policy noeviction`, or an evicted row puts its user back on the defaults.
 */
@Injectable()
export class RedisNotificationPreferenceStore implements INotificationPreferenceStore {
  readonly name = 'redis'
  /** An ECMAScript private field: a client carries its password, and must not be serialized. */
  readonly #redis: RedisPreferenceLike
  private readonly namespace: string

  /**
   * @param options - The Redis client and optional namespace.
   */
  constructor(options: RedisNotificationPreferenceStoreOptions) {
    this.#redis = options.redisClient
    this.namespace = options.namespace ?? 'notification'
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   * @returns The row, or `null`.
   * @throws Error When the stored data is not the JSON this store wrote.
   */
  async get(tenantId: string, userId: string): Promise<StoredPreferences | null> {
    const answer = await this.#redis.eval(GET_LUA, 1, this.key(tenantId, userId))
    const [version, data] = answer as [string | null, string | null]
    if (version === null) {
      return null
    }
    const body = bodyOf(data as string)
    return { overrides: body.overrides, updatedAt: body.updatedAt, version: Number(version) }
  }

  /**
   * Atomic compare-and-set (single `EVAL`); a new row takes its version from the server's clock.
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
    const { overrides, updatedAt } = value
    const written = await this.#redis.eval(
      SET_LUA,
      1,
      this.key(tenantId, userId),
      expectedVersion === null ? '' : String(expectedVersion),
      stringify({ overrides, updatedAt })
    )
    return Number(written) === 1
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   */
  async delete(tenantId: string, userId: string): Promise<void> {
    await this.#redis.del(this.key(tenantId, userId))
  }

  /**
   * Atomic compare-and-delete (single `EVAL`).
   *
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the preferences belong to.
   * @param version - The version the row must hold.
   * @returns Whether the row was removed.
   */
  async deleteIfVersion(tenantId: string, userId: string, version: number): Promise<boolean> {
    const removed = await this.#redis.eval(
      DELETE_IF_LUA,
      1,
      this.key(tenantId, userId),
      String(version)
    )
    return Number(removed) === 1
  }

  /** `{namespace}:preferences:{hashTenantRecipient(tenantId, userId)}`. */
  private key(tenantId: string, userId: string): string {
    assertIdentifies('RedisNotificationPreferenceStore', 'userId', userId)
    return `${this.namespace}:preferences:${hashTenantRecipient(tenantId, userId)}`
  }
}

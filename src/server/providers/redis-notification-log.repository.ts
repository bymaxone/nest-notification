/**
 * @fileoverview Bundled audit-log repository and reader on a host-supplied Redis client.
 * @layer infrastructure
 *
 * One capped list per tenant and class, one platform-wide list per class across the tenants, and one
 * list per class for the platform's own entries (`tenantId: null`). Each write is one
 * Lua script that numbers the entry, pushes it to both lists, trims each to its cap and renews its
 * expiry, so a list never exceeds its bound under concurrency. The recipient is stored already masked
 * by a built-in mask, whatever `audit.maskRecipient` is, and `metadata` is never stored.
 *
 * Every key shares one hash tag, so a cluster serves the script from one slot. Run Redis with
 * `maxmemory-policy noeviction`: an eviction policy may drop a list before its retention.
 *
 * Like `RedisOtpStorage`, it forward-declares the one Redis call it needs, so `ioredis` stays an
 * optional peer dependency.
 */

import { Injectable } from '@nestjs/common'

import { NotificationException } from '../errors'
import type {
  INotificationLogReader,
  INotificationLogRepository,
  NotificationLogClass,
  NotificationLogEntry,
  NotificationLogPage,
  NotificationLogQuery
} from '../interfaces/notification-log-repository.interface'
import { sha256Hex } from '../utils/captured-crypto'
import { maskLogRecipient } from '../utils/mask-log-recipient'
import { classOfEntry } from '../utils/notification-log-class'
import { assertLogQuery } from '../utils/notification-log-query'
import { assertWellFormedId } from '../utils/tenant-scope'
import { bound, LOG_DEFAULTS } from './in-memory-notification-log.repository'

// Read from the global once, when the module loads: this serialises and parses; it decides nothing.
const stringify = JSON.stringify
const parse = JSON.parse

const MS_PER_SECOND = 1000

/** The boundary a refused write names. */
const WRITER = 'NotificationLogWriter'

/**
 * KEYS[1] sequence, KEYS[2] tenant list, KEYS[3] platform list.
 * ARGV[1] entry JSON, ARGV[2] tenant cap, ARGV[3] platform cap, ARGV[4] retention in seconds.
 * Each list element is `<sequence>:<entry JSON>`, newest first.
 */
const WRITE_LUA = `
local seq = redis.call('INCR', KEYS[1])
local element = seq .. ':' .. ARGV[1]
redis.call('LPUSH', KEYS[2], element)
redis.call('LTRIM', KEYS[2], 0, tonumber(ARGV[2]) - 1)
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('LPUSH', KEYS[3], element)
redis.call('LTRIM', KEYS[3], 0, tonumber(ARGV[3]) - 1)
redis.call('EXPIRE', KEYS[3], ARGV[4])
return seq
`

/**
 * KEYS[1] sequence, KEYS[2] list. ARGV[1] entry JSON, ARGV[2] cap, ARGV[3] retention in seconds.
 * The write of an entry that belongs to no tenant: one list, and not the one across the tenants.
 */
const WRITE_OWN_LUA = `
local seq = redis.call('INCR', KEYS[1])
redis.call('LPUSH', KEYS[2], seq .. ':' .. ARGV[1])
redis.call('LTRIM', KEYS[2], 0, tonumber(ARGV[2]) - 1)
redis.call('EXPIRE', KEYS[2], ARGV[3])
return seq
`

/**
 * KEYS[1] list, KEYS[2] sequence. Answers the last sequence issued, then every element, newest first.
 */
const READ_LUA = `
local items = redis.call('LRANGE', KEYS[1], 0, -1)
table.insert(items, 1, redis.call('GET', KEYS[2]) or '0')
return items
`

/** The one Redis call {@link RedisNotificationLogRepository} relies on (ioredis is structurally compatible). */
export interface RedisNotificationLogLike {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>
}

/** Construction options for {@link RedisNotificationLogRepository}. */
export interface RedisNotificationLogOptions {
  /** The host's Redis client. */
  redisClient: RedisNotificationLogLike
  /** Key prefix. Default `'notification'`. */
  namespace?: string
  /** Entries kept per tenant in the delivery list. Default 1,000. */
  maxEntriesPerTenant?: number
  /** Entries kept per tenant in the activity list. Default 1,000. */
  maxActivityPerTenant?: number
  /** Entries kept platform-wide in the delivery list. Default 5,000. */
  maxEntriesPlatform?: number
  /** Entries kept platform-wide in the activity list. Default 5,000. */
  maxActivityPlatform?: number
  /** Seconds a list lives after its last write. Default 604,800. */
  retentionSeconds?: number
  /** The clock, in milliseconds; for tests. */
  now?: () => number
}

/** An element of a list: the sequence it was numbered with and the entry. */
interface Held {
  seq: number
  entry: NotificationLogEntry
}

/**
 * Redis-backed {@link INotificationLogRepository} and {@link INotificationLogReader}.
 *
 * A cursor is the decimal sequence of the last entry of a page; one never issued is refused as an
 * invalid query. The sequence is not bound to a tenant, a class or a query.
 */
@Injectable()
export class RedisNotificationLogRepository
  implements INotificationLogRepository, INotificationLogReader
{
  readonly name = 'redis'
  /** @inheritdoc */
  get limits(): Readonly<{ retentionSeconds: number; maxEntriesPerTenant: number }> {
    return {
      retentionSeconds: this.#retentionSeconds,
      maxEntriesPerTenant: this.#caps.tenant.delivery
    }
  }
  readonly #redis: RedisNotificationLogLike
  readonly #namespace: string
  readonly #caps: Readonly<
    Record<'tenant' | 'platform', Readonly<Record<NotificationLogClass, number>>>
  >
  readonly #retentionSeconds: number
  readonly #now: () => number

  constructor(options: RedisNotificationLogOptions) {
    this.#redis = options.redisClient
    this.#namespace = options.namespace ?? 'notification'
    this.#caps = {
      tenant: {
        delivery: bound(
          'maxEntriesPerTenant',
          options.maxEntriesPerTenant,
          LOG_DEFAULTS.maxEntriesPerTenant
        ),
        activity: bound(
          'maxActivityPerTenant',
          options.maxActivityPerTenant,
          LOG_DEFAULTS.maxActivityPerTenant
        )
      },
      platform: {
        delivery: bound(
          'maxEntriesPlatform',
          options.maxEntriesPlatform,
          LOG_DEFAULTS.maxEntriesPlatform
        ),
        activity: bound(
          'maxActivityPlatform',
          options.maxActivityPlatform,
          LOG_DEFAULTS.maxActivityPlatform
        )
      }
    }
    this.#retentionSeconds = bound(
      'retentionSeconds',
      options.retentionSeconds,
      LOG_DEFAULTS.retentionSeconds
    )
    this.#now = options.now ?? Date.now
  }

  /**
   * @param entry - The audit entry. Its recipient is masked and its `metadata` dropped before it is stored.
   * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for a tenant id that is not well-formed
   *   UTF-16; nothing is written.
   */
  async create(entry: NotificationLogEntry): Promise<void> {
    const { tenantId } = entry
    const { metadata: _metadata, ...rest } = entry
    const entryClass = classOfEntry(entry)
    const delivery = entryClass === 'delivery'
    const body = stringify({ ...rest, recipient: maskLogRecipient(entry.recipient) })
    const cap = delivery ? this.#caps.tenant.delivery : this.#caps.tenant.activity
    if (tenantId !== null) {
      assertWellFormedId(WRITER, 'tenantId', tenantId)
    }
    // The platform's own entry goes to its own list only: no tenant's list and no cross-tenant one.
    const keys =
      tenantId === null
        ? [this.#key('seq'), this.#key(platformList(entryClass))]
        : [
            this.#key('seq'),
            this.#key(tenantList(tenantId, entryClass)),
            this.#key(`p:${entryClass}`)
          ]
    const caps =
      tenantId === null
        ? [cap]
        : [cap, delivery ? this.#caps.platform.delivery : this.#caps.platform.activity]
    const script = tenantId === null ? WRITE_OWN_LUA : WRITE_LUA
    await this.#redis.eval(script, keys.length, ...keys, body, ...caps, this.#retentionSeconds)
  }

  /**
   * @param params - Which list to read, how to filter it and where to resume.
   * @returns Up to `limit` entries newest written first, and the cursor of the next page, if any.
   * @throws NotificationException `INVALID_QUERY` / `LIMIT_EXCEEDED` / `INVALID_SCOPE_IDENTIFIER`.
   */
  async query(params: NotificationLogQuery): Promise<NotificationLogPage> {
    assertLogQuery(params)
    const list =
      params.tenantId === null
        ? `p:${params.entryClass}`
        : tenantList(params.tenantId, params.entryClass)
    return this.#read(list, params)
  }

  /**
   * @param params - Which list to read, how to filter it and where to resume.
   * @returns Up to `limit` of the platform's own entries newest written first, and the cursor of the
   *   next page, if any.
   * @throws NotificationException `INVALID_QUERY` / `LIMIT_EXCEEDED`.
   */
  async listPlatformEntries(
    params: Omit<NotificationLogQuery, 'tenantId'>
  ): Promise<NotificationLogPage> {
    assertLogQuery({ ...params, tenantId: null })
    return this.#read(platformList(params.entryClass), params)
  }

  async #read(
    list: string,
    params: Omit<NotificationLogQuery, 'tenantId'>
  ): Promise<NotificationLogPage> {
    const answer: unknown = await this.#redis.eval(READ_LUA, 2, this.#key(list), this.#key('seq'))
    if (!Array.isArray(answer)) {
      throw new NotificationException('AUDIT_LOG_FAILED', undefined, {
        message: 'The audit log store returned an unreadable reply'
      })
    }
    const [issued, ...elements] = answer as [string, ...string[]]
    const before = params.cursor === undefined ? Infinity : this.#parseCursor(params.cursor, issued)
    const oldest = this.#now() - this.#retentionSeconds * MS_PER_SECOND
    const matching = elements
      .flatMap((element) => this.#hold(element))
      .filter(
        (held) => held.seq < before && held.entry.timestamp >= oldest && matches(held.entry, params)
      )
    const page = matching.slice(0, params.limit)
    const last = page.at(-1)
    return {
      items: page.map((held) => held.entry),
      nextCursor: matching.length > page.length && last ? String(last.seq) : null
    }
  }

  /** `{namespace:log}:<name>`; the braces are the cluster hash tag. */
  #key(name: string): string {
    return `{${this.#namespace}:log}:${name}`
  }

  #parseCursor(cursor: string, issued: string): number {
    const value = Number(cursor)
    if (!/^[1-9][0-9]{0,15}$/.test(cursor) || value > Number(issued)) {
      throw new NotificationException('INVALID_QUERY', { field: 'cursor' })
    }
    return value
  }

  /** The element as an entry, or nothing for one that is not what this class wrote. */
  #hold(element: string): Held[] {
    const colon = element.indexOf(':')
    try {
      const entry: unknown = parse(element.slice(colon + 1))
      return entry !== null
        ? [{ seq: Number(element.slice(0, colon)), entry: entry as NotificationLogEntry }]
        : []
    } catch {
      return []
    }
  }
}

/**
 * The key of a tenant's list. The tenant id is hashed alone, to a fixed length, before the class is
 * joined to it, so no tenant id can reach another tenant's key. A write refuses an id that is not
 * well-formed UTF-16 and accepts every other, `''` included (the audit interceptor records `''` when
 * no resolver answered).
 */
function tenantList(tenantId: string, entryClass: NotificationLogClass): string {
  return `t:${sha256Hex(`${sha256Hex(tenantId)}:${entryClass}`)}`
}

/**
 * The key of the list of the platform's own entries. It has the shape `t:<digest of "platform:<class>">`
 * and a tenant's key `t:<digest of "<64 hex digits>:<class>">`: the first component of a tenant key
 * is a 64-character digest, and `platform` is 8 characters, so no tenant id leads to this key.
 */
function platformList(entryClass: NotificationLogClass): string {
  return `t:${sha256Hex(`platform:${entryClass}`)}`
}

function matches(
  entry: NotificationLogEntry,
  params: Omit<NotificationLogQuery, 'tenantId'>
): boolean {
  return (
    entry.timestamp >= params.from &&
    entry.timestamp < params.to &&
    (params.channels === undefined || params.channels.includes(entry.channel)) &&
    (params.verbs === undefined || params.verbs.includes(entry.verb)) &&
    (params.purpose === undefined || entry.purpose === params.purpose)
  )
}

/**
 * @fileoverview In-memory audit repository that also reads back, for development and tests.
 * @layer infrastructure
 *
 * Implements both `INotificationLogRepository` and `INotificationLogReader` over bounded lists:
 * a delivery list and an activity list for each tenant, and one of each across all tenants (what
 * a platform read returns). Each list keeps its newest entries, drops what is older than the
 * retention, and never keeps `metadata`. It holds the lists of at most `maxTenants` tenants: a write
 * for one more drops the tenant written least recently. A list that lapsed is released by the first
 * sweep after it, and a write runs a sweep at most once in a retention window; a read releases the
 * list it read.
 *
 * DO NOT USE IN MULTI-INSTANCE PRODUCTION: the entries live in this process and are lost on
 * restart.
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
import { classOfEntry } from '../utils/notification-log-class'
import { assertLogQuery } from '../utils/notification-log-query'

const MS_PER_SECOND = 1000
const DEFAULTS = {
  maxEntriesPerTenant: 1000,
  maxActivityPerTenant: 1000,
  maxEntriesPlatform: 5000,
  maxActivityPlatform: 5000,
  maxTenants: 1000,
  retentionSeconds: 604_800
} as const

/** The bounds of an {@link InMemoryNotificationLogRepository}; each is a positive integer. */
export interface InMemoryNotificationLogOptions {
  /** Delivery entries kept per tenant (default 1,000). */
  maxEntriesPerTenant?: number
  /** Activity entries kept per tenant (default 1,000). */
  maxActivityPerTenant?: number
  /** Delivery entries kept across all tenants (default 5,000). */
  maxEntriesPlatform?: number
  /** Activity entries kept across all tenants (default 5,000). */
  maxActivityPlatform?: number
  /** Tenants whose lists are kept; the one written least recently is dropped (default 1,000). */
  maxTenants?: number
  /** How long an entry is kept, in seconds (default 604,800: seven days). */
  retentionSeconds?: number
  /** The clock, in epoch milliseconds; a test supplies its own. */
  now?: () => number
}

/** One kept entry and its place in the order of writing. */
interface Kept {
  seq: number
  entry: NotificationLogEntry
}

/** One bound: the default when it is `undefined`, else a positive safe integer or a refusal. */
function bound(name: string, value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new NotificationException('INVALID_QUERY', { field: name })
  }
  return value
}

/** The bounds with the defaults filled in; a bound that is not a positive integer is refused. */
function resolveBounds(
  options: Omit<InMemoryNotificationLogOptions, 'now'>
): Required<Omit<InMemoryNotificationLogOptions, 'now'>> {
  return {
    maxEntriesPerTenant: bound(
      'maxEntriesPerTenant',
      options.maxEntriesPerTenant,
      DEFAULTS.maxEntriesPerTenant
    ),
    maxActivityPerTenant: bound(
      'maxActivityPerTenant',
      options.maxActivityPerTenant,
      DEFAULTS.maxActivityPerTenant
    ),
    maxEntriesPlatform: bound(
      'maxEntriesPlatform',
      options.maxEntriesPlatform,
      DEFAULTS.maxEntriesPlatform
    ),
    maxActivityPlatform: bound(
      'maxActivityPlatform',
      options.maxActivityPlatform,
      DEFAULTS.maxActivityPlatform
    ),
    maxTenants: bound('maxTenants', options.maxTenants, DEFAULTS.maxTenants),
    retentionSeconds: bound('retentionSeconds', options.retentionSeconds, DEFAULTS.retentionSeconds)
  }
}

/** Process-local audit repository and reader for dev/test. */
@Injectable()
export class InMemoryNotificationLogRepository
  implements INotificationLogRepository, INotificationLogReader
{
  readonly name = 'memory'
  private readonly bounds: Required<Omit<InMemoryNotificationLogOptions, 'now'>>
  private readonly now: () => number
  private readonly lists = new Map<string, Kept[]>()
  /** The tenants that hold lists, the one written least recently first. */
  private readonly tenants = new Set<string>()
  private nextSweep = 0
  private seq = 0

  /**
   * @param options - The bounds and the clock.
   * @throws NotificationException `INVALID_QUERY` (`details.field` names it) when a bound is not a
   *   positive integer.
   */
  constructor(options: InMemoryNotificationLogOptions = {}) {
    const { now, ...bounds } = options
    this.bounds = resolveBounds(bounds)
    this.now = now ?? Date.now
  }

  /**
   * Keeps the entry, without its `metadata`, in its tenant's list and in the platform's.
   *
   * @param entry - The entry to record.
   */
  async create(entry: NotificationLogEntry): Promise<void> {
    const { metadata: _metadata, ...rest } = entry
    const kept = structuredClone(rest)
    const entryClass = classOfEntry(entry)
    this.sweepWhenDue()
    this.append(this.listKey(entryClass, entry.tenantId), kept, this.tenantCap(entryClass))
    this.append(this.listKey(entryClass, null), kept, this.platformCap(entryClass))
    this.touch(entry.tenantId)
  }

  /**
   * Reads one page, newest written first.
   *
   * @param params - What to read.
   * @returns The page; entries older than the retention are not in it.
   * @throws NotificationException see {@link assertLogQuery}; `INVALID_QUERY` also for a cursor this
   *   repository did not issue.
   */
  async query(params: NotificationLogQuery): Promise<NotificationLogPage> {
    assertLogQuery(params)
    const before = params.cursor === undefined ? Infinity : this.parseCursor(params.cursor)
    const matching = this.live(this.listKey(params.entryClass, params.tenantId))
      .filter((kept) => kept.seq < before && this.matches(kept.entry, params))
      .reverse()
    const page = matching.slice(0, params.limit)
    const last = page.at(-1)
    return {
      items: page.map((kept) => structuredClone(kept.entry)),
      nextCursor: matching.length > page.length && last ? String(last.seq) : null
    }
  }

  private listKey(entryClass: NotificationLogClass, tenantId: string | null): string {
    return tenantId === null ? `${entryClass}:*` : `${entryClass}:t:${tenantId}`
  }

  private tenantCap(entryClass: NotificationLogClass): number {
    return entryClass === 'delivery'
      ? this.bounds.maxEntriesPerTenant
      : this.bounds.maxActivityPerTenant
  }

  private platformCap(entryClass: NotificationLogClass): number {
    return entryClass === 'delivery'
      ? this.bounds.maxEntriesPlatform
      : this.bounds.maxActivityPlatform
  }

  private append(key: string, entry: NotificationLogEntry, cap: number): void {
    const list = this.live(key)
    this.seq += 1
    list.push({ seq: this.seq, entry })
    list.splice(0, Math.max(0, list.length - cap))
    this.lists.set(key, list)
  }

  /** The list with what outlived the retention removed, and no key left for an empty one. */
  private live(key: string): Kept[] {
    const oldest = this.now() - this.bounds.retentionSeconds * MS_PER_SECOND
    const list = (this.lists.get(key) ?? []).filter((kept) => kept.entry.timestamp >= oldest)
    if (list.length === 0) {
      this.lists.delete(key)
      this.forgetWhenBare(key)
    } else {
      this.lists.set(key, list)
    }
    return list
  }

  /** Lets go of every list that lapsed, at most once in a retention window. */
  private sweepWhenDue(): void {
    const now = this.now()
    if (now < this.nextSweep) return
    this.nextSweep = now + this.bounds.retentionSeconds * MS_PER_SECOND
    for (const key of [...this.lists.keys()]) {
      this.live(key)
    }
  }

  /** Stops counting a tenant against the cap once neither of its lists is held. */
  private forgetWhenBare(key: string): void {
    const marker = ':t:'
    const at = key.indexOf(marker)
    if (at < 0) return
    const tenantId = key.slice(at + marker.length)
    if (
      !this.lists.has(this.listKey('delivery', tenantId)) &&
      !this.lists.has(this.listKey('activity', tenantId))
    ) {
      this.tenants.delete(tenantId)
    }
  }

  /** Marks the tenant as written just now, and drops the one written longest ago past the cap. */
  private touch(tenantId: string): void {
    this.tenants.delete(tenantId)
    this.tenants.add(tenantId)
    for (const oldest of this.tenants) {
      if (this.tenants.size <= this.bounds.maxTenants) break
      this.tenants.delete(oldest)
      this.lists.delete(this.listKey('delivery', oldest))
      this.lists.delete(this.listKey('activity', oldest))
    }
  }

  private matches(entry: NotificationLogEntry, params: NotificationLogQuery): boolean {
    return (
      entry.timestamp >= params.from &&
      entry.timestamp < params.to &&
      (params.channels === undefined || params.channels.includes(entry.channel)) &&
      (params.verbs === undefined || params.verbs.includes(entry.verb)) &&
      (params.purpose === undefined || entry.purpose === params.purpose)
    )
  }

  private parseCursor(cursor: string): number {
    const value = Number(cursor)
    if (!/^[1-9][0-9]{0,15}$/.test(cursor) || !Number.isSafeInteger(value)) {
      throw new NotificationException('INVALID_QUERY', { field: 'cursor' })
    }
    return value
  }
}

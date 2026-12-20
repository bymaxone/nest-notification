/**
 * @fileoverview In-memory audit repository that also reads back, for development and tests.
 * @layer infrastructure
 *
 * Implements both `INotificationLogRepository` and `INotificationLogReader` over bounded lists:
 * a delivery list and an activity list for each tenant, and one of each across all tenants (what
 * a platform read returns). An entry of the platform itself (`tenantId: null`) has a delivery list
 * and an activity list of its own, kept apart from every tenant's and left out of the lists across
 * all tenants. Each list keeps its newest entries, drops what is older than the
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
import { assertWellFormedId } from '../utils/tenant-scope'

const MS_PER_SECOND = 1000
/** The default bounds the in-memory and the Redis log repositories share; an option overrides one. */
export const LOG_DEFAULTS = {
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

/** The lists of one tenant, or of the platform, by class; a class with no entry has no list. */
type Lists = Map<NotificationLogClass, Kept[]>

/** One kept entry and its place in the order of writing. */
interface Kept {
  seq: number
  entry: NotificationLogEntry
}

/** One bound: the default when it is `undefined`, else a positive safe integer or a refusal. */
export function bound(name: string, value: unknown, fallback: number): number {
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
      LOG_DEFAULTS.maxEntriesPerTenant
    ),
    maxActivityPerTenant: bound(
      'maxActivityPerTenant',
      options.maxActivityPerTenant,
      LOG_DEFAULTS.maxActivityPerTenant
    ),
    maxEntriesPlatform: bound(
      'maxEntriesPlatform',
      options.maxEntriesPlatform,
      LOG_DEFAULTS.maxEntriesPlatform
    ),
    maxActivityPlatform: bound(
      'maxActivityPlatform',
      options.maxActivityPlatform,
      LOG_DEFAULTS.maxActivityPlatform
    ),
    maxTenants: bound('maxTenants', options.maxTenants, LOG_DEFAULTS.maxTenants),
    retentionSeconds: bound(
      'retentionSeconds',
      options.retentionSeconds,
      LOG_DEFAULTS.retentionSeconds
    )
  }
}

/** Process-local audit repository and reader for dev/test. */
@Injectable()
export class InMemoryNotificationLogRepository
  implements INotificationLogRepository, INotificationLogReader
{
  readonly name = 'memory'
  /** @inheritdoc */
  get limits(): Readonly<{ retentionSeconds: number; maxEntriesPerTenant: number }> {
    return {
      retentionSeconds: this.bounds.retentionSeconds,
      maxEntriesPerTenant: this.bounds.maxEntriesPerTenant
    }
  }
  private readonly bounds: Required<Omit<InMemoryNotificationLogOptions, 'now'>>
  private readonly now: () => number
  private readonly platform: Lists = new Map()
  /** The lists of the platform's own entries (`tenantId: null`): no tenant's, not `platform`. */
  private readonly own: Lists = new Map()
  /** The tenants that hold a list, the one written least recently first. */
  private readonly tenants = new Map<string, Lists>()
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
   * Keeps the entry, without its `metadata`, in its tenant's list and in the platform's. An entry
   * with `tenantId: null` goes to the platform's own lists alone.
   *
   * @param entry - The entry to record.
   * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for a tenant id that is not well-formed
   *   UTF-16; nothing is written.
   */
  async create(entry: NotificationLogEntry): Promise<void> {
    const { tenantId } = entry
    if (tenantId !== null) {
      assertWellFormedId('NotificationLogWriter', 'tenantId', tenantId)
    }
    const { metadata: _metadata, ...rest } = entry
    const kept = structuredClone(rest)
    const entryClass = classOfEntry(entry)
    this.sweepWhenDue()
    if (tenantId === null) {
      this.push(this.own, entryClass, kept, this.tenantCap(entryClass))
      return
    }
    this.push(this.platform, entryClass, kept, this.platformCap(entryClass))
    const mine = this.liveTenant(tenantId) ?? new Map<NotificationLogClass, Kept[]>()
    this.push(mine, entryClass, kept, this.tenantCap(entryClass))
    this.tenants.delete(tenantId)
    this.tenants.set(tenantId, mine)
    this.evict()
  }

  /**
   * Reads one page, newest written first.
   *
   * @param params - What to read.
   * @returns The page; entries older than the retention are not in it.
   * @throws NotificationException see {@link assertLogQuery}; `INVALID_QUERY` also for a cursor above
   *   every sequence number this repository has assigned.
   */
  async query(params: NotificationLogQuery): Promise<NotificationLogPage> {
    assertLogQuery(params)
    return this.page(this.read(params.entryClass, params.tenantId), params)
  }

  /**
   * Reads one page of the platform's own entries, newest written first.
   *
   * @param params - What to read.
   * @returns The page; entries older than the retention are not in it.
   * @throws NotificationException see {@link assertLogQuery}.
   */
  async listPlatformEntries(
    params: Omit<NotificationLogQuery, 'tenantId'>
  ): Promise<NotificationLogPage> {
    assertLogQuery({ ...params, tenantId: null })
    return this.page(this.liveList(this.own, params.entryClass), params)
  }

  private page(
    kept: readonly Kept[],
    params: Omit<NotificationLogQuery, 'tenantId'>
  ): NotificationLogPage {
    const before = params.cursor === undefined ? Infinity : this.parseCursor(params.cursor)
    const matching = kept
      .filter((one) => one.seq < before && this.matches(one.entry, params))
      .reverse()
    const page = matching.slice(0, params.limit)
    const last = page.at(-1)
    return {
      items: page.map((kept) => structuredClone(kept.entry)),
      nextCursor: matching.length > page.length && last ? String(last.seq) : null
    }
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

  private push(
    lists: Lists,
    entryClass: NotificationLogClass,
    entry: NotificationLogEntry,
    cap: number
  ): void {
    const list = this.liveList(lists, entryClass)
    this.seq += 1
    list.push({ seq: this.seq, entry })
    list.splice(0, Math.max(0, list.length - cap))
    lists.set(entryClass, list)
  }

  /** What a read of the tenant's (or, for `null`, the platform's) list of this class sees. */
  private read(entryClass: NotificationLogClass, tenantId: string | null): Kept[] {
    const lists = tenantId === null ? this.platform : this.liveTenant(tenantId)
    return lists === undefined ? [] : this.liveList(lists, entryClass)
  }

  /** The list with what outlived the retention removed, and no entry left for an empty one. */
  private liveList(lists: Lists, entryClass: NotificationLogClass): Kept[] {
    const oldest = this.now() - this.bounds.retentionSeconds * MS_PER_SECOND
    const list = (lists.get(entryClass) ?? []).filter((kept) => kept.entry.timestamp >= oldest)
    if (list.length === 0) {
      lists.delete(entryClass)
    } else {
      lists.set(entryClass, list)
    }
    return list
  }

  /** The tenant's lists, pruned; a tenant left with none is no longer held, so it is not counted. */
  private liveTenant(tenantId: string): Lists | undefined {
    const lists = this.tenants.get(tenantId)
    if (lists === undefined) return undefined
    for (const entryClass of [...lists.keys()]) this.liveList(lists, entryClass)
    if (lists.size > 0) return lists
    this.tenants.delete(tenantId)
    return undefined
  }

  /** Lets go of every list that lapsed, at most once in a retention window. */
  private sweepWhenDue(): void {
    const now = this.now()
    if (now < this.nextSweep) return
    this.nextSweep = now + this.bounds.retentionSeconds * MS_PER_SECOND
    for (const tenantId of [...this.tenants.keys()]) this.liveTenant(tenantId)
    for (const entryClass of [...this.platform.keys()]) this.liveList(this.platform, entryClass)
    for (const entryClass of [...this.own.keys()]) this.liveList(this.own, entryClass)
  }

  /** Drops the tenants written longest ago until no more than `maxTenants` are held. */
  private evict(): void {
    for (const oldest of this.tenants.keys()) {
      if (this.tenants.size <= this.bounds.maxTenants) break
      this.tenants.delete(oldest)
    }
  }

  private matches(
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

  private parseCursor(cursor: string): number {
    const value = Number(cursor)
    // A counter never reaches 2^53, so a value above it is also above every number assigned.
    if (!/^[1-9][0-9]{0,15}$/.test(cursor) || value > this.seq) {
      throw new NotificationException('INVALID_QUERY', { field: 'cursor' })
    }
    return value
  }
}

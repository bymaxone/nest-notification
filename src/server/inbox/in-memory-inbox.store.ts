/**
 * @fileoverview Process-local inbox store for development and tests.
 * @layer infrastructure
 */

import { Injectable } from '@nestjs/common'

import type {
  IInboxStore,
  InboxItem,
  InboxStoreListParams
} from '../interfaces/inbox-store.interface'
import { hashTenantRecipient } from '../utils/hash'
import { assertIdentifies } from '../utils/tenant-scope'
import { assertItemId } from './inbox-cursor'

/** Newest first: the greater id sorts earlier. */
function newestFirst(left: InboxItem, right: InboxItem): number {
  const [lower] = [left.id, right.id].sort()
  return lower === left.id ? 1 : -1
}

/** Marks the unread items `matches` picks, and answers how many there were. */
function mark(
  items: readonly InboxItem[],
  at: number,
  matches: (item: InboxItem) => boolean
): number {
  const unread = items.filter((item) => item.readAt === null && matches(item))
  for (const item of unread) {
    item.readAt = at
  }
  return unread.length
}

/**
 * Inbox store held in this process. Items are lost on restart and not shared between instances:
 * use {@link RedisInboxStore} or a database store in production.
 */
@Injectable()
export class InMemoryInboxStore implements IInboxStore {
  readonly name = 'memory'
  /** By pair digest, newest first. */
  private readonly inboxes = new Map<string, InboxItem[]>()

  /**
   * Trims with no await inside, which is what makes it atomic.
   *
   * @param item - The item to store.
   * @param maxItems - How many of the newest items the pair keeps.
   * @param retentionSeconds - Older items are removed.
   */
  async append(item: InboxItem, maxItems: number, retentionSeconds: number): Promise<void> {
    assertItemId(item.id)
    const key = this.key(item.tenantId, item.userId)
    const oldest = item.createdAt - retentionSeconds * 1000
    const kept = (this.inboxes.get(key) ?? []).filter(
      (held) => held.createdAt >= oldest && held.id !== item.id
    )
    kept.push(structuredClone(item))
    this.inboxes.set(key, kept.sort(newestFirst).slice(0, maxItems))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param params - The page asked for.
   * @returns Copies of the items, newest first.
   */
  async list(tenantId: string, userId: string, params: InboxStoreListParams): Promise<InboxItem[]> {
    const { limit, beforeId, isUnreadOnly, notBefore } = params
    const page = this.held(tenantId, userId, notBefore).filter(
      (item) =>
        (beforeId === undefined || item.id < beforeId) && (!isUnreadOnly || item.readAt === null)
    )
    return structuredClone(page.slice(0, limit))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param notBefore - Older items do not count.
   * @returns How many items are unread.
   */
  async countUnread(tenantId: string, userId: string, notBefore: number): Promise<number> {
    return this.held(tenantId, userId, notBefore).filter((item) => item.readAt === null).length
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param ids - The items to mark; an unknown id changes nothing.
   * @param at - When they were read.
   * @param notBefore - Older items are not marked.
   * @returns How many items changed.
   */
  async markRead(
    tenantId: string,
    userId: string,
    ids: readonly string[],
    at: number,
    notBefore: number
  ): Promise<number> {
    const wanted = new Set(ids)
    return mark(this.held(tenantId, userId, notBefore), at, (item) => wanted.has(item.id))
  }

  /**
   * @param tenantId - Tenant isolation scope.
   * @param userId - The user the inbox belongs to.
   * @param at - When they were read.
   * @param notBefore - Older items are not marked.
   * @returns How many items changed.
   */
  async markAllRead(
    tenantId: string,
    userId: string,
    at: number,
    notBefore: number
  ): Promise<number> {
    return mark(this.held(tenantId, userId, notBefore), at, () => true)
  }

  private held(tenantId: string, userId: string, notBefore: number): InboxItem[] {
    const items = this.inboxes.get(this.key(tenantId, userId)) ?? []
    return items.filter((item) => item.createdAt >= notBefore)
  }

  private key(tenantId: string, userId: string): string {
    assertIdentifies('InMemoryInboxStore', 'userId', userId)
    return hashTenantRecipient(tenantId, userId)
  }
}

/**
 * @fileoverview The store port of the in-app inbox.
 * @layer domain
 */

import type { InboxItemView } from '../../shared/types/inbox.types'

/** One stored inbox item. */
export interface InboxItem extends InboxItemView {
  tenantId: string
  userId: string
}

/** What a page of `list` asks for. */
export interface InboxStoreListParams {
  /** The most items to answer. */
  limit: number
  /** Only items whose id sorts below this one. The item itself may be gone. */
  beforeId?: string
  isUnreadOnly: boolean
  /** Items created before this instant, in epoch milliseconds, do not exist. */
  notBefore: number
}

/**
 * Persistence of the inbox, one list per `(tenantId, userId)`. No method reaches across pairs.
 *
 * Ids are 1 to 128 printable ASCII characters that sort by creation; "newest" means the greatest
 * id, and `append` refuses any other id. A `body` or `target` that was not given is absent in the answer, not `null`.
 * `notBefore` hides what has outlived the retention, whether or not the store has removed it.
 * `inboxStoreContract` in `./testing` checks these rules.
 */
export interface IInboxStore {
  /** The store's name, used in errors. */
  readonly name: string
  /**
   * Stores an item and, in the same atomic step, removes the oldest items of its pair beyond
   * `maxItems`. The store may remove anything older than `retentionSeconds`. A pair holds one
   * item per id: appending an id it holds replaces that item, its `readAt` included.
   */
  append(item: InboxItem, maxItems: number, retentionSeconds: number): Promise<void>
  /** At most `limit` items, newest first. */
  list(tenantId: string, userId: string, params: InboxStoreListParams): Promise<InboxItem[]>
  /** How many items are unread. */
  countUnread(tenantId: string, userId: string, notBefore: number): Promise<number>
  /** Marks the given unread items read at `at`, and answers how many it changed. */
  markRead(
    tenantId: string,
    userId: string,
    ids: readonly string[],
    at: number,
    notBefore: number
  ): Promise<number>
  /** Marks every unread item read at `at`, and answers how many it changed. */
  markAllRead(tenantId: string, userId: string, at: number, notBefore: number): Promise<number>
}

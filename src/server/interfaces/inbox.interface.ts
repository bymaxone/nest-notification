/**
 * @fileoverview The `inbox` option and the inputs and answers of `InboxService`.
 * @layer domain
 */

import type { InboxItemView } from '../../shared/types/inbox.types'
import type { IInboxStore } from './inbox-store.interface'

/** The in-app inbox. */
export interface InboxOptions {
  /** Where the items are kept. A ready instance, or a class with no constructor parameters. */
  store: IInboxStore | (new () => IInboxStore)
  /** The newest items a user keeps: 1 to 1,000. Default: 200. */
  maxItemsPerUser?: number
  /** How long an item exists, in seconds. Default: 7,776,000 (90 days). */
  retentionSeconds?: number
}

/** Whose inbox. Both are at most 128 characters; pass them from the authenticated principal. */
export interface InboxScope {
  tenantId: string
  userId: string
}

/** A page of the inbox to read. */
export interface InboxListInput extends InboxScope {
  /** 1 to 100. Default: 20. */
  limit?: number
  /** The `nextCursor` of the page before, of the same tenant and user. */
  cursor?: string
  isUnreadOnly?: boolean
}

/** One page, newest first. */
export interface InboxPage {
  items: InboxItemView[]
  /** `null` on the last page. */
  nextCursor: string | null
  /** The unread items of the whole inbox. */
  unread: number
}

/** The unread items of an inbox. */
export interface InboxUnreadCount {
  unread: number
}

/** How the inbox is configured. Every number is `null` without the `inbox` option. */
export interface InboxConfig {
  isConfigured: boolean
  /** The store's name. */
  store: string | null
  maxItemsPerUser: number | null
  retentionSeconds: number | null
  hasAnnouncer: boolean
  defaultLimit: number | null
  maxLimit: number | null
}

/**
 * @fileoverview The `inbox` option and the inputs and answers of `InboxService`.
 * @layer domain
 */

import type { InboxItemView, InboxTarget } from '../../shared/types/inbox.types'
import type { IInboxAnnouncer } from './inbox-announcer.interface'
import type { IInboxStore } from './inbox-store.interface'
import type { NotificationPreferenceRef } from './notification-preferences.interface'

/** The in-app inbox. */
export interface InboxOptions {
  /** Where the items are kept. A ready instance, or a class with no constructor parameters. */
  store: IInboxStore | (new () => IInboxStore)
  /** The newest items a user keeps: 1 to 1,000. Default: 200. */
  maxItemsPerUser?: number
  /** How long an item exists, in seconds. Default: 7,776,000 (90 days). */
  retentionSeconds?: number
  /** Told what changed, for a live client. A ready instance, or a class with no parameters. */
  announcer?: IInboxAnnouncer | (new () => IInboxAnnouncer)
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

/** A new item for one user. `title` and `body` are stored and answered as plain text. */
export interface InboxPublishInput extends InboxScope {
  /** 1 to 64 characters of `a-z`, `0-9`, `_`, `.` and `-`. */
  type: string
  /** 1 to 200 characters, with no control character. */
  title: string
  /** At most 1,000 characters, with no control character, a line break included. */
  body?: string
  /** An in-app path of at most 512 characters that starts with exactly one `/`, or nowhere. */
  target?: InboxTarget
  /** The preference event to ask about: a user who switched `in_app` off gets nothing. */
  preference?: Pick<NotificationPreferenceRef, 'event'>
}

/** What `publish` did. A skipped publish stores nothing, so it has no id. */
export type InboxPublishResult = { id: string; isSkipped: false } | { id: null; isSkipped: true }

/** The items to mark read. */
export interface InboxMarkReadInput extends InboxScope {
  /** 1 to 100 item ids. An id the inbox does not hold changes nothing. */
  ids: readonly string[]
}

/** What a mark changed. `unread` is read after the write, so a concurrent publish may be in it. */
export interface InboxMarkResult {
  /** The items this call changed from unread to read. */
  updated: number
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

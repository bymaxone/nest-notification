/**
 * @fileoverview The live seam of the in-app inbox.
 * @layer domain
 */

import type { InboxItemView } from '../../shared/types/inbox.types'

/** What changed in one user's inbox. */
export interface InboxAnnouncement {
  tenantId: string
  userId: string
  kind: 'created' | 'read' | 'all_read'
  /** The stored item, on `created` only. */
  item?: InboxItemView
  /** The unread items, read after the write. */
  unread: number
}

/**
 * Tells an open client that its inbox changed, for example over the application's realtime
 * transport. Best effort: a failure or a call that does not settle in 2,000 ms is logged and never
 * fails the write, and the list stays the source of truth.
 */
export interface IInboxAnnouncer {
  announce(event: InboxAnnouncement): void | Promise<void>
}

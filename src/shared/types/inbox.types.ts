/**
 * @fileoverview The in-app inbox shapes a client receives.
 * @layer domain
 */

/** Where an item leads: an in-app path the client resolves with its own router, or nowhere. */
export type InboxTarget = { kind: 'route'; path: string } | { kind: 'none' }

/** One inbox item as the service answers it. `title` and `body` are plain text. */
export interface InboxItemView {
  /** Unique within one inbox; ids sort by creation. */
  id: string
  type: string
  title: string
  body?: string
  target?: InboxTarget
  /** Epoch milliseconds. */
  createdAt: number
  /** Epoch milliseconds, or `null` while unread. */
  readAt: number | null
}

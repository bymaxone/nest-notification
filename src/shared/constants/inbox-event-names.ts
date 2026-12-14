/**
 * @fileoverview The live events of the in-app inbox, so a client and its server agree on the names.
 * @layer domain
 */

/** One name per kind of announcement. */
export const INBOX_EVENT_NAMES = {
  created: 'notification.created',
  read: 'notification.read',
  all_read: 'notification.all_read'
} as const

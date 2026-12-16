/**
 * @fileoverview Which list an audit entry belongs to: delivery or activity.
 * @layer domain
 *
 * A reader lists what was delivered apart from what a user or an operator changed, so every verb
 * is classified here, once. The table is a `Record` over the verb union: a verb added to the union
 * without a class here does not compile.
 */

import type {
  NotificationLogClass,
  NotificationLogEntry,
  NotificationLogVerb
} from '../interfaces/notification-log-repository.interface'

/** The class of every verb. An entry on the `in_app` channel is `activity` whatever its verb. */
export const NOTIFICATION_LOG_VERB_CLASS: Readonly<
  Record<NotificationLogVerb, NotificationLogClass>
> = {
  sent: 'delivery',
  generated: 'delivery',
  verified: 'delivery',
  failed: 'delivery',
  cooldown_blocked: 'delivery',
  max_attempts_exceeded: 'delivery',
  skipped: 'delivery',
  preferences_changed: 'activity',
  inbox_published: 'activity',
  inbox_read: 'activity',
  inbox_all_read: 'activity',
  push_device_registered: 'activity',
  push_device_unregistered: 'activity'
}

/**
 * The class of one entry.
 *
 * @param entry - The entry.
 * @returns `activity` for any `in_app` entry (the inbox writes `skipped` there, which is not a
 *   delivery), otherwise the class of its verb.
 */
export function classOfEntry(
  entry: Pick<NotificationLogEntry, 'channel' | 'verb'>
): NotificationLogClass {
  return entry.channel === 'in_app' ? 'activity' : NOTIFICATION_LOG_VERB_CLASS[entry.verb]
}

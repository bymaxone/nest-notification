/**
 * @fileoverview The preference check of a send: whether the user a send names wants it.
 * @layer application
 */

import type { Logger } from '@nestjs/common'

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NOTIFICATION_LOG_EVENTS } from '../constants/log-events.constants'
import { NotificationException } from '../errors/notification-exception'
import type { NotificationPreferenceRef } from '../interfaces/notification-preferences.interface'
import { copyByName } from '../utils/bounded-list'
import { logEvent } from '../utils/log-event'
import { PREFERENCE_REF_KEYS } from '../utils/preference-ref'
import { pinOnce } from '../utils/realm-root'
import type { NotificationPreferencesService } from './notification-preferences.service'

/** One warning per module: every send of a host that forgot the option would repeat it. */
const warned = new WeakSet<ResolvedNotificationOptions>()

/** What the check of one send needs. */
export interface PreferenceGateInput {
  service: NotificationPreferencesService | undefined
  options: ResolvedNotificationOptions
  logger: Logger
  /** The `preference` the send carries. */
  preference: unknown
  tenantId: string
  channel: PreferenceChannel
  /** The sending service, for a realm refusal. */
  owner: string
}

/**
 * Asks the user's preferences about a send that carries `preference`. Without the `preferences`
 * option the send goes on, and the module's first one logs a warning.
 *
 * @param input - The send's preference and scope.
 * @returns The preference that refuses the send, read once, or `undefined` when the send goes on.
 * @throws NotificationException `INVALID_QUERY` (not an object, or an unknown event),
 * `INVALID_SCOPE_IDENTIFIER` or `PREFERENCE_STORE_UNAVAILABLE`.
 */
export async function refusalOf(
  input: PreferenceGateInput
): Promise<NotificationPreferenceRef | undefined> {
  const { service, options, logger, preference, tenantId, channel, owner } = input
  if (!options.preferences || !service) {
    warnNotConfigured(options, logger)
    return undefined
  }
  if (typeof preference !== 'object' || preference === null) {
    throw new NotificationException('INVALID_QUERY', { field: 'preference' })
  }
  const { userId, event } = copyByName(preference, PREFERENCE_REF_KEYS) as Record<string, unknown>
  const ref = { userId: userId as string, event: event as string }
  const isAllowed = await pinOnce(service.isAllowed({ tenantId, ...ref, channel }), owner)
  return isAllowed ? undefined : ref
}

function warnNotConfigured(options: ResolvedNotificationOptions, logger: Logger): void {
  if (warned.has(options)) {
    return
  }
  warned.add(options)
  logEvent(
    logger,
    'warn',
    NOTIFICATION_LOG_EVENTS.PREFERENCES_NOT_CONFIGURED,
    "[BYMAX_NOTIFICATION_PREFERENCES_NOT_CONFIGURED] A send carried `preference`, but the module has no 'preferences' option, so it was sent without the check."
  )
}

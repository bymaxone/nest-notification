/**
 * @fileoverview The fields of the `preference` a send carries.
 * @layer utils
 */

import type { NotificationPreferenceRef } from '../interfaces/notification-preferences.interface'

/** Every field of {@link NotificationPreferenceRef}, by name. */
export const PREFERENCE_REF_KEYS = [
  'userId',
  'event'
] as const satisfies readonly (keyof NotificationPreferenceRef)[]

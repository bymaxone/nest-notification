/**
 * @fileoverview Holds what a preference store answers to the shape the service reads.
 * @layer utils
 */

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import { NotificationException } from '../errors/notification-exception'
import type { StoredPreferences } from '../interfaces/notification-preference-store.interface'
import { readName } from '../utils/read-options'
import { cellFor } from './preference-catalogue'
import type { ResolvedPreferenceEvent } from './preference-catalogue'

/** A row as the service uses it. */
export interface PreferenceRow {
  version: number
  overrides: StoredPreferences['overrides']
}

/** The refusal of an answer of the wrong kind; nothing of the answer is kept. */
function refuse(providerName: string): never {
  throw new NotificationException('PREFERENCE_STORE_UNAVAILABLE', { providerName })
}

/**
 * The row a store answered `get` with.
 *
 * @param answer - What the store answered.
 * @param providerName - The store's name, for the refusal.
 * @returns The row, or `undefined` when the user has none.
 * @throws NotificationException `PREFERENCE_STORE_UNAVAILABLE` for anything that is not `null` or a row.
 */
export function rowOf(answer: unknown, providerName: string): PreferenceRow | undefined {
  if (answer === null) {
    return undefined
  }
  if (typeof answer !== 'object') {
    return refuse(providerName)
  }
  const { version, overrides } = answer as Partial<StoredPreferences>
  if (
    typeof version !== 'number' ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    typeof overrides !== 'object' ||
    overrides === null ||
    Array.isArray(overrides)
  ) {
    return refuse(providerName)
  }
  return { version, overrides }
}

/**
 * Whether one `(event, channel)` is on for the user: a locked pair always, a channel the event does
 * not list never, otherwise what the row says over the default. An event the row holds and the
 * catalogue does not is never read.
 *
 * @param event - The event of the catalogue.
 * @param channel - The channel asked about.
 * @param row - The user's row, if any; not read for a locked or unlisted pair.
 * @param providerName - The store's name, for the refusal.
 * @returns Whether the pair is on.
 * @throws NotificationException `PREFERENCE_STORE_UNAVAILABLE` when the cell holds no boolean.
 */
export function isEnabled(
  event: ResolvedPreferenceEvent,
  channel: PreferenceChannel,
  row: PreferenceRow | undefined,
  providerName: string
): boolean {
  const { isAvailable, isLocked, defaultValue } = cellFor(event, channel)
  if (isLocked) {
    return true
  }
  if (!isAvailable) {
    return false
  }
  // `readName`, so an event key or a channel is never answered by the realm root: `constructor`
  // is a valid event key.
  const cells: unknown = row === undefined ? undefined : readName(row.overrides, event.key)
  if (cells === undefined) {
    return defaultValue
  }
  if (typeof cells !== 'object' || cells === null) {
    return refuse(providerName)
  }
  const value: unknown = readName(cells, channel)
  if (value === undefined) {
    return defaultValue
  }
  return typeof value === 'boolean' ? value : refuse(providerName)
}

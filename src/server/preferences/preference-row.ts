/**
 * @fileoverview Holds what a preference store answers to the shape the service reads.
 * @layer utils
 */

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import type { StoredPreferences } from '../interfaces/notification-preference-store.interface'
import { isPlainOrClassInstance, readName } from '../utils/read-options'
import { PREFERENCE_CHANNELS, cellFor } from './preference-catalogue'
import type { ResolvedPreferenceEvent } from './preference-catalogue'

/** What the row says for the channels of one event. */
type Choices = ReadonlyMap<PreferenceChannel, boolean>

/** A row as the service uses it: a copy of what was asked for, so the answer is read once. */
export interface PreferenceRow {
  version: number
  choices: ReadonlyMap<string, Choices>
}

/** The refusal of an answer of the wrong kind; the caller reports it as the store's failure. */
function refuse(): never {
  throw new TypeError('The preference store answered something that is not a row')
}

/** An object whose names are its content: a `Map`, a `Date` or a list holds it elsewhere. */
function record(value: unknown): object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return refuse()
  }
  return isPlainOrClassInstance(value) ? value : refuse()
}

/** The choices of one event, over its channels that a user can change. */
function choicesOf(held: object, event: ResolvedPreferenceEvent): Choices {
  const choices = new Map<PreferenceChannel, boolean>()
  for (const channel of PREFERENCE_CHANNELS) {
    const { isAvailable, isLocked } = cellFor(event, channel)
    const value: unknown = isAvailable && !isLocked ? readName(held, channel) : undefined
    if (value !== undefined) {
      choices.set(channel, typeof value === 'boolean' ? value : refuse())
    }
  }
  return choices
}

/**
 * The row a store answered `get` with, copied for the events asked about.
 *
 * @param answer - What the store answered.
 * @param events - The events of the catalogue to copy; what the row holds beyond them is not read.
 * @returns The row, or `undefined` when the user has none.
 * @throws TypeError For anything that is not `null` or a row; a getter of the answer may throw its own.
 */
export function rowOf(
  answer: unknown,
  events: readonly ResolvedPreferenceEvent[]
): PreferenceRow | undefined {
  if (answer === null) {
    return undefined
  }
  if (typeof answer !== 'object') {
    return refuse()
  }
  const { version, overrides } = answer as Partial<StoredPreferences>
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return refuse()
  }
  const rows = record(overrides)
  const choices = new Map<string, Choices>()
  for (const event of events) {
    // `readName`, so an event key is never answered by the realm root: `constructor` is a valid one.
    const held: unknown = readName(rows, event.key)
    if (held !== undefined) {
      choices.set(event.key, choicesOf(record(held), event))
    }
  }
  return { version, choices }
}

/**
 * Whether one `(event, channel)` is on for the user: a locked pair always, a channel the event does
 * not list never, otherwise what the row says over the default.
 *
 * @param event - The event of the catalogue.
 * @param channel - The channel asked about.
 * @param row - The user's row, if any.
 * @returns Whether the pair is on.
 */
export function isEnabled(
  event: ResolvedPreferenceEvent,
  channel: PreferenceChannel,
  row: PreferenceRow | undefined
): boolean {
  const { isAvailable, isLocked, defaultValue } = cellFor(event, channel)
  if (isLocked) {
    return true
  }
  if (!isAvailable) {
    return false
  }
  return row?.choices.get(event.key)?.get(channel) ?? defaultValue
}

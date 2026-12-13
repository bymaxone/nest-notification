/**
 * @fileoverview The changes of an `update`: read once, validated, and applied over a row.
 * @layer utils
 */

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import { NotificationException } from '../errors/notification-exception'
import type { StoredPreferences } from '../interfaces/notification-preference-store.interface'
import type { PreferenceChange } from '../interfaces/notification-preferences.interface'
import { copyByName } from '../utils/bounded-list'
import { nullProto } from '../utils/read-options'
import { PREFERENCE_CHANNELS, cellFor } from './preference-catalogue'
import type { ResolvedPreferences } from './preference-catalogue'
import { isEnabled } from './preference-row'
import type { PreferenceRow } from './preference-row'

/** The most changes one `update` carries. */
export const MAX_CHANGES = 600

const CHANGE_KEYS = [
  'event',
  'channel',
  'isEnabled'
] as const satisfies readonly (keyof PreferenceChange)[]

/** The cells that hold a value other than the one before, by channel. */
export type ChangedCells = ReadonlyMap<PreferenceChannel, readonly string[]>

/** What applying changes to a row gives. */
export interface AppliedChanges {
  /** What the row is to hold: the cells that differ from their defaults. */
  overrides: StoredPreferences['overrides']
  changed: ChangedCells
}

function invalid(field: string): NotificationException {
  return new NotificationException('INVALID_QUERY', { field })
}

function readChange(entry: unknown, catalogue: ResolvedPreferences): PreferenceChange {
  if (typeof entry !== 'object' || entry === null) {
    throw invalid('changes')
  }
  const { event, channel, isEnabled } = copyByName(entry, CHANGE_KEYS) as Record<string, unknown>
  const known = typeof event === 'string' ? catalogue.byKey.get(event) : undefined
  if (known === undefined) {
    throw invalid('changes.event')
  }
  const named = channel as PreferenceChannel
  if (!PREFERENCE_CHANNELS.includes(named) || !cellFor(known, named).isAvailable) {
    throw invalid('changes.channel')
  }
  if (typeof isEnabled !== 'boolean') {
    throw invalid('changes.isEnabled')
  }
  return { event: known.key, channel: named, isEnabled }
}

/**
 * Reads the changes once and validates all of them before any is applied.
 *
 * @param value - What the caller gave as `changes`.
 * @param catalogue - The configured events.
 * @returns A copy of the changes, in order.
 * @throws NotificationException `INVALID_QUERY`, or `PREFERENCE_LOCKED` for a locked pair
 * switched off.
 */
export function readChanges(value: unknown, catalogue: ResolvedPreferences): PreferenceChange[] {
  if (!Array.isArray(value)) {
    throw invalid('changes')
  }
  // The length is read once: it bounds the loop that reads the entries.
  const length = value.length
  if (length < 1 || length > MAX_CHANGES) {
    throw invalid('changes')
  }
  const changes: PreferenceChange[] = []
  for (let index = 0; index < length; index += 1) {
    changes.push(readChange(value.at(index), catalogue))
  }
  for (const { event, channel, isEnabled: wanted } of changes) {
    const known = catalogue.byKey.get(event)
    if (!wanted && known && cellFor(known, channel).isLocked) {
      throw new NotificationException('PREFERENCE_LOCKED', { event, channel })
    }
  }
  return changes
}

/**
 * The `expectedVersion` of an `update`.
 *
 * @param value - What the caller gave; `0` is the version of a user with no row.
 * @returns The version, or `undefined` when none was given.
 * @throws NotificationException `INVALID_QUERY`.
 */
export function readExpectedVersion(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalid('expectedVersion')
  }
  return value
}

/**
 * Applies changes over a row. Only the catalogue's events are kept, so a removed event is dropped.
 *
 * @param catalogue - The configured events.
 * @param row - The row read from the store, if any.
 * @param changes - The validated changes; a later one of a cell wins.
 * @returns What to store and which cells changed.
 */
export function applyChanges(
  catalogue: ResolvedPreferences,
  row: PreferenceRow | undefined,
  changes: readonly PreferenceChange[]
): AppliedChanges {
  const wanted = new Map(changes.map((c) => [`${c.event} ${c.channel}`, c.isEnabled]))
  const changed = new Map<PreferenceChannel, string[]>()
  const overrides: [string, Partial<Record<PreferenceChannel, boolean>>][] = []
  for (const event of catalogue.events) {
    const differing: [PreferenceChannel, boolean][] = []
    for (const channel of PREFERENCE_CHANNELS) {
      const before = isEnabled(event, channel, row)
      const after = wanted.get(`${event.key} ${channel}`) ?? before
      if (after !== before) {
        changed.set(channel, [...(changed.get(channel) ?? []), event.key])
      }
      if (after !== cellFor(event, channel).defaultValue) {
        differing.push([channel, after])
      }
    }
    if (differing.length > 0) {
      overrides.push([event.key, Object.fromEntries(differing)])
    }
  }
  // `fromEntries` defines each key as the object's own, `__proto__` included.
  return { overrides: nullProto(Object.fromEntries(overrides)), changed }
}

/**
 * The cells a row holds away from their defaults, which a `reset` changes back.
 *
 * @param catalogue - The configured events.
 * @param row - The row read from the store.
 * @returns The keys of the events, by channel.
 */
export function overriddenCells(catalogue: ResolvedPreferences, row: PreferenceRow): ChangedCells {
  const changed = new Map<PreferenceChannel, string[]>()
  for (const event of catalogue.events) {
    for (const channel of PREFERENCE_CHANNELS) {
      if (isEnabled(event, channel, row) !== cellFor(event, channel).defaultValue) {
        changed.set(channel, [...(changed.get(channel) ?? []), event.key])
      }
    }
  }
  return changed
}

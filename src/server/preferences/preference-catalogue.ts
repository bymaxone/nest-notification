/**
 * @fileoverview The `preferences` option: read once, validated, and resolved into the catalogue.
 * @layer application
 */

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import { assertObject, received } from '../config/option-numbers'
import type {
  NotificationEventDefinition,
  PreferencesOptions
} from '../interfaces/notification-preferences.interface'
import { namesOf, nullProto, readName, readOptionKeys } from '../utils/read-options'

/** The channels a preference can name, in the order every answer lists them. */
export const PREFERENCE_CHANNELS = [
  'email',
  'push',
  'in_app'
] as const satisfies readonly PreferenceChannel[]

/** The most events a catalogue holds. */
export const MAX_EVENTS = 200

/** What an event key is made of. A stored row's key outside it is not carried into a write. */
export const EVENT_KEY = /^[a-z0-9_.-]{1,64}$/

/** The most events a written row holds: room to replace a whole catalogue. */
export const MAX_ROW_EVENTS = 2 * MAX_EVENTS

/** Every key of the `preferences` section. */
export const PREFERENCES_KEYS = [
  'store',
  'events'
] as const satisfies readonly (keyof PreferencesOptions)[]

/** Every key of an event definition. */
export const EVENT_KEYS = [
  'key',
  'channels',
  'defaults',
  'locked'
] as const satisfies readonly (keyof NotificationEventDefinition)[]

/** What one event means on one channel. */
export interface PreferenceCell {
  isAvailable: boolean
  isLocked: boolean
  defaultValue: boolean
}

/** One event of the resolved catalogue. */
export interface ResolvedPreferenceEvent {
  key: string
  cells: Readonly<Record<PreferenceChannel, PreferenceCell>>
}

/** The resolved catalogue, in the configured order and by key. */
export interface ResolvedPreferences {
  events: readonly ResolvedPreferenceEvent[]
  byKey: ReadonlyMap<string, ResolvedPreferenceEvent>
}

/** The cell of an event on a channel. */
export function cellFor(
  event: ResolvedPreferenceEvent,
  channel: PreferenceChannel
): PreferenceCell {
  return readName(event.cells, channel) as PreferenceCell
}

/** A copy of a list, so what is validated is what is used; anything else is left for the validator. */
function copyList<T>(value: T): T {
  return Array.isArray(value) ? (Array.from(value) as T) : value
}

function readEvent(raw: NotificationEventDefinition): NotificationEventDefinition {
  // A `null` stays, so the validator refuses it: an event with no lock is not one that asked for none.
  const event = readOptionKeys(raw, EVENT_KEYS, ['locked'])
  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    return event
  }
  event.channels = copyList(event.channels)
  if (event.locked !== undefined) {
    event.locked = copyList(event.locked)
  }
  const defaults: unknown = event.defaults
  if (typeof defaults === 'object' && defaults !== null && !Array.isArray(defaults)) {
    // Every name is kept, so a misspelled channel is refused and not read as "on".
    const entries = namesOf(defaults).map((name) => [name, readName(defaults, name)] as const)
    event.defaults = nullProto(Object.fromEntries(entries) as object)
  }
  return event
}

/**
 * Reads the `preferences` section once into plain objects.
 *
 * @param preferences - The section as the host gave it.
 * @returns A copy of the same shape; a value of another kind is returned as it is.
 */
export function readPreferencesOptions(preferences: PreferencesOptions): PreferencesOptions {
  const read = readOptionKeys(preferences, PREFERENCES_KEYS)
  if (Array.isArray(read?.events)) {
    read.events = Array.from(read.events, readEvent)
  }
  return read
}

function refuse(problem: string): never {
  throw new Error(`[BymaxNotificationModule] options.preferences.${problem}`)
}

/** A list of channels with no repeats, or a refusal naming `path`. */
function channelList(path: string, value: unknown): readonly PreferenceChannel[] {
  if (!Array.isArray(value)) {
    return refuse(`${path} must be an array, got ${received(value)}`)
  }
  const list = value as readonly unknown[]
  if (!list.every((channel) => PREFERENCE_CHANNELS.includes(channel as PreferenceChannel))) {
    return refuse(`${path} may only hold: ${PREFERENCE_CHANNELS.join(', ')}`)
  }
  if (new Set(list).size !== list.length) {
    return refuse(`${path} names a channel twice`)
  }
  return list as readonly PreferenceChannel[]
}

function validateDefaults(
  path: string,
  event: NotificationEventDefinition,
  channels: readonly PreferenceChannel[],
  locked: readonly PreferenceChannel[]
): void {
  assertObject(`${path}.defaults`, event.defaults)
  for (const [name, value] of Object.entries(event.defaults)) {
    if (!channels.includes(name as PreferenceChannel)) {
      refuse(
        `${path.slice('preferences.'.length)}.defaults names a channel the event does not list`
      )
    }
    if (typeof value !== 'boolean') {
      refuse(`${path.slice('preferences.'.length)}.defaults.${name} must be a boolean`)
    }
    if (value === false && locked.includes(name as PreferenceChannel)) {
      refuse(`${path.slice('preferences.'.length)}.defaults.${name} is off on a locked channel`)
    }
  }
}

function validateEvent(event: NotificationEventDefinition, index: number): void {
  const path = `events[${String(index)}]`
  assertObject(`preferences.${path}`, event)
  if (typeof event.key !== 'string' || !EVENT_KEY.test(event.key)) {
    refuse(`${path}.key must be 1 to 64 characters of a-z 0-9 _ . -`)
  }
  const channels = channelList(`${path}.channels`, event.channels)
  if (channels.length === 0) {
    refuse(`${path}.channels must name at least one channel`)
  }
  const locked = event.locked === undefined ? [] : channelList(`${path}.locked`, event.locked)
  if (!locked.every((channel) => channels.includes(channel))) {
    refuse(`${path}.locked names a channel the event does not list`)
  }
  validateDefaults(`preferences.${path}`, event, channels, locked)
}

/**
 * Validates the `preferences` section, throwing on the first problem.
 *
 * @param preferences - The section, already read once.
 * @throws Error When the store is missing or the catalogue is malformed.
 */
export function validatePreferencesOptions(preferences: PreferencesOptions): void {
  assertObject('preferences', preferences)
  if (!preferences.store) {
    refuse("store is required when 'preferences' is configured")
  }
  const events: unknown = preferences.events
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS) {
    refuse(`events must hold 1 to ${String(MAX_EVENTS)} events`)
  }
  preferences.events.forEach(validateEvent)
  if (new Set(preferences.events.map((event) => event.key)).size !== preferences.events.length) {
    refuse('events has two events with one key')
  }
}

function cellOf(event: NotificationEventDefinition, channel: PreferenceChannel): PreferenceCell {
  const isAvailable = event.channels.includes(channel)
  const isLocked = event.locked?.includes(channel) === true
  const set: unknown = readName(event.defaults, channel)
  return nullProto({ isAvailable, isLocked, defaultValue: isAvailable && set !== false })
}

/**
 * Resolves a validated catalogue into its cells.
 *
 * @param events - The catalogue, already validated.
 * @returns The events in order and by key.
 */
export function resolveCatalogue(
  events: readonly NotificationEventDefinition[]
): ResolvedPreferences {
  const resolved = events.map((event) =>
    nullProto({
      key: event.key,
      cells: nullProto({
        email: cellOf(event, 'email'),
        push: cellOf(event, 'push'),
        in_app: cellOf(event, 'in_app')
      })
    })
  )
  return nullProto({
    events: resolved,
    byKey: new Map(resolved.map((event) => [event.key, event]))
  })
}

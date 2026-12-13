/**
 * @fileoverview Public types of the per-user notification preferences.
 * @layer domain
 */

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import type { INotificationPreferenceStore } from './notification-preference-store.interface'

/** One event a user can be notified about. */
export interface NotificationEventDefinition {
  /** 1 to 64 characters of `a-z 0-9 _ . -`. */
  key: string
  /** The channels this event can use. */
  channels: readonly PreferenceChannel[]
  /** What a user who changed nothing receives. A channel not named here is on. */
  defaults: Partial<Record<PreferenceChannel, boolean>>
  /** Channels that are always on and cannot be switched off. */
  locked?: readonly PreferenceChannel[]
}

/** The `preferences` option of the module. */
export interface PreferencesOptions {
  /** Where the preferences are kept. A ready instance, or a class with no constructor parameters. */
  store: INotificationPreferenceStore | (new () => INotificationPreferenceStore)
  /** The catalogue: 1 to 200 events with unique keys. */
  events: readonly NotificationEventDefinition[]
}

/** The catalogue as configured, with every default spelled out. */
export interface PreferenceCatalogue {
  events: {
    key: string
    channels: PreferenceChannel[]
    /** `false` for a channel the event does not list. */
    defaults: Record<PreferenceChannel, boolean>
    locked: PreferenceChannel[]
  }[]
}

/** One cell of a user's preferences. */
export interface PreferenceState {
  isEnabled: boolean
  isLocked: boolean
  /** Whether the event lists the channel. */
  isAvailable: boolean
}

/** A user's preferences over the whole catalogue. */
export interface PreferencesView {
  /** The stored row's version, or `0` when the user has none. */
  version: number
  events: { key: string; channels: Record<PreferenceChannel, PreferenceState> }[]
}

/** Whose preferences. Pass both from the authenticated principal, never from the request body. */
export interface PreferenceScope {
  tenantId: string
  userId: string
}

/** The input of `resolve`. */
export interface PreferenceResolveInput extends PreferenceScope {
  event: string
}

/** The input of `isAllowed`. */
export interface PreferenceCheckInput extends PreferenceResolveInput {
  channel: PreferenceChannel
}

/** One cell an `update` changes. */
export interface PreferenceChange {
  event: string
  channel: PreferenceChannel
  isEnabled: boolean
}

/** The input of `update`. */
export interface PreferenceUpdateInput extends PreferenceScope {
  /** 1 to 600 changes, applied in order. */
  changes: readonly PreferenceChange[]
  /** The `version` of the view the changes were made on; a stale one is refused. */
  expectedVersion?: number
}

/**
 * Names the user and the event a send is about. A send that carries it is made only when the user's
 * preferences allow it. OTP codes and security mail carry none.
 */
export interface NotificationPreferenceRef {
  userId: string
  event: string
}

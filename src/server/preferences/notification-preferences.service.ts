/**
 * @fileoverview `NotificationPreferencesService`: what a user wants, on which channel.
 * @layer application
 */

import { Inject, Injectable, Optional } from '@nestjs/common'

import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import {
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_PREFERENCE_STORE
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type { INotificationPreferenceStore } from '../interfaces/notification-preference-store.interface'
import type {
  PreferenceCatalogue,
  PreferenceCheckInput,
  PreferenceResolveInput,
  PreferenceScope,
  PreferenceState,
  PreferencesView
} from '../interfaces/notification-preferences.interface'
import { readHostName } from '../utils/host-name'
import { assertStandardRealmRoot, checkedAwait, ownChecked } from '../utils/realm-root'
import { assertIdentifies } from '../utils/tenant-scope'
import { cellFor, PREFERENCE_CHANNELS } from './preference-catalogue'
import type { ResolvedPreferenceEvent, ResolvedPreferences } from './preference-catalogue'
import { isEnabled, rowOf } from './preference-row'
import type { PreferenceRow } from './preference-row'

const OWNER = 'NotificationPreferencesService'

/** The refusal of a parameter; `field` names it and its value is not echoed. */
function invalid(field: string): NotificationException {
  return new NotificationException('INVALID_QUERY', { field })
}

/** The fields of an input, each read once. */
function fieldsOf<T extends PreferenceScope>(input: T): Partial<Record<keyof T, unknown>> {
  if (typeof input !== 'object' || input === null) {
    throw invalid('input')
  }
  return input as Partial<Record<keyof T, unknown>>
}

/** The validated scope of a call. */
function scopeOf(tenantId: unknown, userId: unknown): PreferenceScope {
  assertIdentifies(OWNER, 'tenantId', tenantId as string)
  assertIdentifies(OWNER, 'userId', userId as string)
  return { tenantId: tenantId as string, userId: userId as string }
}

/** Reads and reports per-user notification preferences over the configured catalogue. */
@Injectable()
export class NotificationPreferencesService {
  /**
   * @param options - The resolved, frozen module options.
   * @param store - The configured preference store; absent without the `preferences` option.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_PREFERENCE_STORE)
    private readonly store?: INotificationPreferenceStore | null
  ) {}

  /**
   * The configured catalogue.
   *
   * @returns Each event with its channels, defaults and locked channels.
   * @throws NotificationException `PREFERENCES_NOT_CONFIGURED`.
   */
  describe(): PreferenceCatalogue {
    const { events } = this.require()
    return {
      events: events.map((event) => {
        const { key, cells } = event
        return {
          key,
          channels: PREFERENCE_CHANNELS.filter((channel) => cellFor(event, channel).isAvailable),
          defaults: {
            email: cells.email.defaultValue,
            push: cells.push.defaultValue,
            in_app: cells.in_app.defaultValue
          },
          locked: PREFERENCE_CHANNELS.filter((channel) => cellFor(event, channel).isLocked)
        }
      })
    }
  }

  /**
   * A user's preferences over the whole catalogue. Never writes.
   *
   * @param input - Whose preferences.
   * @returns Every event and channel, with the row's version (`0` when there is none).
   * @throws NotificationException `PREFERENCES_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY` or `PREFERENCE_STORE_UNAVAILABLE`.
   */
  get(input: PreferenceScope): Promise<PreferencesView> {
    return ownChecked(this.view(input), OWNER)
  }

  /**
   * Whether a user receives an event on a channel. A locked pair and a channel the event does not
   * list are answered without reading the store.
   *
   * @param input - The user, the event and the channel.
   * @returns Whether to send.
   * @throws NotificationException `PREFERENCES_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY` (also for an event that is not in the catalogue) or `PREFERENCE_STORE_UNAVAILABLE`.
   */
  isAllowed(input: PreferenceCheckInput): Promise<boolean> {
    return ownChecked(this.allowed(input), OWNER)
  }

  /**
   * {@link isAllowed} for each of the three channels, over one read of the store.
   *
   * @param input - The user and the event.
   * @returns The answer per channel.
   * @throws NotificationException As {@link isAllowed}; a store failure rejects the whole call when
   * any of the three channels needs the row.
   */
  resolve(input: PreferenceResolveInput): Promise<Record<PreferenceChannel, boolean>> {
    return ownChecked(this.resolved(input), OWNER)
  }

  private async view(input: PreferenceScope): Promise<PreferencesView> {
    const { events } = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const row = await checkedAwait(this.load(scope, events), OWNER)
    return {
      version: row?.version ?? 0,
      events: events.map((event) => {
        const state = (channel: PreferenceChannel): PreferenceState => ({
          isEnabled: isEnabled(event, channel, row),
          isLocked: cellFor(event, channel).isLocked,
          isAvailable: cellFor(event, channel).isAvailable
        })
        return {
          key: event.key,
          channels: { email: state('email'), push: state('push'), in_app: state('in_app') }
        }
      })
    }
  }

  private async allowed(input: PreferenceCheckInput): Promise<boolean> {
    const catalogue = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const event = this.eventOf(catalogue, fields.event)
    const channel = fields.channel as PreferenceChannel
    if (!PREFERENCE_CHANNELS.includes(channel)) {
      throw invalid('channel')
    }
    const row = this.needsRow(event, channel)
      ? await checkedAwait(this.load(scope, [event]), OWNER)
      : undefined
    return isEnabled(event, channel, row)
  }

  private async resolved(
    input: PreferenceResolveInput
  ): Promise<Record<PreferenceChannel, boolean>> {
    const catalogue = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const event = this.eventOf(catalogue, fields.event)
    const needed = PREFERENCE_CHANNELS.some((channel) => this.needsRow(event, channel))
    const row = needed ? await checkedAwait(this.load(scope, [event]), OWNER) : undefined
    return {
      email: isEnabled(event, 'email', row),
      push: isEnabled(event, 'push', row),
      in_app: isEnabled(event, 'in_app', row)
    }
  }

  /** Only a listed channel that is not locked depends on what the user chose. */
  private needsRow(event: ResolvedPreferenceEvent, channel: PreferenceChannel): boolean {
    const { isAvailable, isLocked } = cellFor(event, channel)
    return isAvailable && !isLocked
  }

  private eventOf(catalogue: ResolvedPreferences, key: unknown): ResolvedPreferenceEvent {
    const event = typeof key === 'string' ? catalogue.byKey.get(key) : undefined
    if (event === undefined) {
      throw invalid('event')
    }
    return event
  }

  private require(): ResolvedPreferences {
    const preferences = this.options.preferences
    if (!preferences || !this.store) {
      throw new NotificationException('PREFERENCES_NOT_CONFIGURED')
    }
    return preferences
  }

  private storeName(): string {
    return readHostName(() => this.store?.name)
  }

  /** Reads the user's row; any failure of the store becomes `PREFERENCE_STORE_UNAVAILABLE`. */
  private async load(
    scope: PreferenceScope,
    events: readonly ResolvedPreferenceEvent[]
  ): Promise<PreferenceRow | undefined> {
    const store = this.store as INotificationPreferenceStore
    let row: PreferenceRow | undefined
    let failure: { cause: unknown } | undefined
    try {
      row = rowOf(await checkedAwait(store.get(scope.tenantId, scope.userId), OWNER), events)
    } catch (cause) {
      failure = { cause }
    }
    // The store and the getters of its answer are host code, so the realm is judged once they
    // have run, however they ended: its refusal is never reported as the store's failure.
    assertStandardRealmRoot(OWNER)
    if (failure) {
      throw new NotificationException(
        'PREFERENCE_STORE_UNAVAILABLE',
        { providerName: this.storeName() },
        failure
      )
    }
    return row
  }
}

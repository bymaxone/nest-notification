/**
 * @fileoverview `NotificationPreferencesService`: what a user wants, on which channel.
 * @layer application
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import type { PreferenceChannel } from '../../shared/types/preference-channel.types'
import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_PREFERENCE_STORE
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type {
  INotificationPreferenceStore,
  PreferencesWrite
} from '../interfaces/notification-preference-store.interface'
import type {
  PreferenceCatalogue,
  PreferenceCheckInput,
  PreferenceResolveInput,
  PreferenceScope,
  PreferenceState,
  PreferencesView,
  PreferenceUpdateInput
} from '../interfaces/notification-preferences.interface'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { readHostName } from '../utils/host-name'
import { isLibraryError } from '../utils/is-library-error'
import { assertStandardRealmRoot, checkedAwait, ownChecked } from '../utils/realm-root'
import { scopeIdentifier } from '../utils/scope-identifier'
import { assertIdentifies } from '../utils/tenant-scope'
import { cellFor, PREFERENCE_CHANNELS } from './preference-catalogue'
import type { ResolvedPreferenceEvent, ResolvedPreferences } from './preference-catalogue'
import {
  applyChanges,
  overriddenCells,
  readChanges,
  readExpectedVersion
} from './preference-changes'
import type { ChangedCells } from './preference-changes'
import { isEnabled, rowOf } from './preference-row'
import type { PreferenceRow } from './preference-row'

const OWNER = 'NotificationPreferencesService'

/** How many times an `update` with no `expectedVersion` reads again after another write won. */
const MAX_RETRIES = 3

/** What a removal answers when the row it read was no longer the row. */
const LOST_RACE = Symbol('lost race')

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
  scopeIdentifier(OWNER, 'userId', userId)
  return { tenantId: tenantId as string, userId: userId as string }
}

/** The entry of one channel's changes; an unreadable row is named with no events. */
function preferenceEntry(
  scope: PreferenceScope,
  channel: PreferenceChannel,
  events: readonly string[],
  providerName: string,
  maskRecipient: (recipient: string) => string
): NotificationLogEntry {
  return {
    timestamp: Date.now(),
    tenantId: scope.tenantId,
    channel,
    verb: 'preferences_changed',
    recipient: maskRecipient(scope.userId),
    userId: scope.userId,
    providerName,
    ...(events.length === 0 ? {} : { metadata: { events: [...events] } })
  }
}

/** The audit failure of a change that is already stored says so; any other error passes. */
function storedButNotAudited(error: unknown): unknown {
  if (!isCode(error, NOTIFICATION_ERROR_CODES.AUDIT_LOG_FAILED)) {
    return error
  }
  return new NotificationException('PREFERENCE_AUDIT_FAILED', undefined, {
    cause: (error as NotificationException).cause
  })
}

function isCode(error: unknown, code: string): boolean {
  return isLibraryError(error) && (error as NotificationException).code === code
}

function isStoreFailure(error: unknown): boolean {
  return isCode(error, NOTIFICATION_ERROR_CODES.PREFERENCE_STORE_UNAVAILABLE)
}

/** Whether a row holds exactly the overrides a write carried: the same events, channels and choices. */
function holdsOverrides(row: PreferenceRow, overrides: PreferencesWrite['overrides']): boolean {
  const wanted = Object.entries(overrides)
  return (
    wanted.length === row.carried.size &&
    wanted.every(([event, choices]) => {
      const held = row.carried.get(event)
      const entries = Object.entries(choices)
      return (
        held !== undefined &&
        held.size === entries.length &&
        entries.every(([channel, isOn]) => held.get(channel as PreferenceChannel) === isOn)
      )
    })
  )
}

/** Every channel some event lists, with no events named. */
function everyChannel(catalogue: ResolvedPreferences): ChangedCells {
  const listed = PREFERENCE_CHANNELS.filter((channel) =>
    catalogue.events.some((event) => cellFor(event, channel).isAvailable)
  )
  return new Map(listed.map((channel) => [channel, []]))
}

/** What a row, or its absence, says over the whole catalogue. */
function viewOf(
  events: readonly ResolvedPreferenceEvent[],
  row: PreferenceRow | undefined
): PreferencesView {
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

/** Reads and changes per-user notification preferences over the configured catalogue. */
@Injectable()
export class NotificationPreferencesService {
  /** @internal */
  private readonly auditWarning = new AuditWriteWarning(
    new Logger(NotificationPreferencesService.name),
    'preferences'
  )

  /**
   * @param options - The resolved, frozen module options.
   * @param auditLog - The audit-log repository (no-op when none configured).
   * @param store - The configured preference store; absent without the `preferences` option.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    private readonly auditLog: INotificationLogRepository,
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

  /**
   * Changes a user's preferences. Every change is validated before any is stored. Each unlocked
   * cell given is stored as given and every other stored choice is kept, so a call whose cells are
   * already stored writes nothing.
   *
   * @param input - The user, the changes and, optionally, the version they were made on.
   * @returns The preferences after the write.
   * @throws NotificationException `PREFERENCES_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY`, `PREFERENCE_LOCKED`, `PREFERENCE_CONFLICT`, `PREFERENCE_ROW_FULL`,
   * `PREFERENCE_STORE_UNAVAILABLE`,
   * `PREFERENCE_AUDIT_FAILED` (stored but not audited; only when `audit.swallowErrors` is `false`)
   * or `PREFERENCE_STORED_NOT_READ` (stored, and the store failed the read that follows).
   */
  update(input: PreferenceUpdateInput): Promise<PreferencesView> {
    return ownChecked(this.updated(input), OWNER)
  }

  /**
   * Removes a user's row, so every cell is back on its default. It also removes a row that cannot
   * be read.
   *
   * @param input - Whose preferences.
   * @returns The defaults.
   * @throws NotificationException `PREFERENCES_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `PREFERENCE_STORE_UNAVAILABLE`, or `PREFERENCE_AUDIT_FAILED`.
   */
  reset(input: PreferenceScope): Promise<PreferencesView> {
    return ownChecked(this.restored(input), OWNER)
  }

  private async updated(input: PreferenceUpdateInput): Promise<PreferencesView> {
    const catalogue = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const changes = readChanges(fields.changes, catalogue)
    const expected = readExpectedVersion(fields.expectedVersion)
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      const row = await checkedAwait(this.load(scope, catalogue.events, true), OWNER)
      if (expected !== undefined && expected !== (row?.version ?? 0)) {
        break
      }
      const { overrides, changed, isDirty } = applyChanges(catalogue, row, changes)
      const value = { overrides, updatedAt: Date.now() }
      const isStored =
        !isDirty ||
        (await checkedAwait(
          this.saved(scope, value, row?.version ?? null, catalogue.events),
          OWNER
        ))
      if (isStored) {
        await checkedAwait(this.audit(scope, changed), OWNER)
        // Nothing was written: the row just read is the answer.
        return !isDirty
          ? viewOf(catalogue.events, row)
          : await checkedAwait(this.readBack(scope), OWNER)
      }
      if (expected !== undefined) {
        break
      }
    }
    throw new NotificationException('PREFERENCE_CONFLICT')
  }

  /** The view after a write. A store that cannot answer by now does not undo it, and says so. */
  private async readBack(scope: PreferenceScope): Promise<PreferencesView> {
    try {
      return await checkedAwait(this.view(scope), OWNER)
    } catch (error) {
      if (!isStoreFailure(error)) {
        throw error
      }
      throw new NotificationException('PREFERENCE_STORED_NOT_READ', undefined, {
        cause: (error as NotificationException).cause
      })
    }
  }

  private async restored(input: PreferenceScope): Promise<PreferencesView> {
    const catalogue = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      const outcome = await checkedAwait(this.removal(scope, catalogue), OWNER)
      if (outcome !== LOST_RACE) {
        return viewOf(catalogue.events, undefined)
      }
    }
    throw new NotificationException('PREFERENCE_CONFLICT')
  }

  /**
   * One attempt to remove the row, and to audit what it held. A store that can delete under a
   * version removes the row it read, so an update that landed since is read again, not lost.
   */
  private async removal(
    scope: PreferenceScope,
    catalogue: ResolvedPreferences
  ): Promise<typeof LOST_RACE | undefined> {
    let row: PreferenceRow | undefined
    let isUnreadable = false
    try {
      row = await checkedAwait(this.load(scope, catalogue.events), OWNER)
    } catch (error) {
      if (!isStoreFailure(error)) {
        throw error
      }
      isUnreadable = true
    }
    if (row === undefined && !isUnreadable) {
      return undefined
    }
    const isRemoved = await checkedAwait(this.remove(scope, row?.version), OWNER)
    if (!isRemoved) {
      return LOST_RACE
    }
    // What an unreadable row held is unknown: every channel of the catalogue is named, with no events.
    const changed = row ? overriddenCells(catalogue, row) : everyChannel(catalogue)
    await checkedAwait(this.audit(scope, changed), OWNER)
    return undefined
  }

  private async view(input: PreferenceScope): Promise<PreferencesView> {
    const { events } = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    return viewOf(events, await checkedAwait(this.load(scope, events), OWNER))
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
    events: readonly ResolvedPreferenceEvent[],
    isForWrite = false
  ): Promise<PreferenceRow | undefined> {
    const store = this.store as INotificationPreferenceStore
    let row: PreferenceRow | undefined
    let failure: { cause: unknown } | undefined
    try {
      const answer = await checkedAwait(store.get(scope.tenantId, scope.userId), OWNER)
      row = rowOf(answer, events, isForWrite)
    } catch (cause) {
      failure = { cause }
    }
    this.judge(failure)
    return row
  }

  /** The store's compare-and-set; an answer that is not a boolean is the store's failure. */
  private async save(
    scope: PreferenceScope,
    value: PreferencesWrite,
    expectedVersion: number | null
  ): Promise<boolean> {
    const store = this.store as INotificationPreferenceStore
    let answer: unknown
    let failure: { cause: unknown } | undefined
    try {
      const pending = store.set(scope.tenantId, scope.userId, value, expectedVersion)
      answer = await checkedAwait(pending, OWNER)
      if (typeof answer !== 'boolean') {
        throw new TypeError('The preference store did not say whether it wrote')
      }
    } catch (cause) {
      failure = { cause }
    }
    this.judge(failure)
    return answer === true
  }

  /**
   * Removes the row the caller read, and answers whether it did. Under a version, when the store
   * can delete under one and the row was readable; otherwise the row goes whatever it holds.
   */
  private async remove(scope: PreferenceScope, version: number | undefined): Promise<boolean> {
    const store = this.store as INotificationPreferenceStore
    let isRemoved = true
    let failure: { cause: unknown } | undefined
    try {
      if (version !== undefined && typeof store.deleteIfVersion === 'function') {
        const answer: unknown = await checkedAwait(
          store.deleteIfVersion(scope.tenantId, scope.userId, version),
          OWNER
        )
        if (typeof answer !== 'boolean') {
          throw new TypeError('The preference store did not say whether it deleted')
        }
        isRemoved = answer
      } else {
        await checkedAwait(store.delete(scope.tenantId, scope.userId), OWNER)
      }
    } catch (cause) {
      failure = { cause }
    }
    this.judge(failure)
    return isRemoved
  }

  /**
   * The store's compare-and-set. A write that fails may still have been applied, and its reply
   * lost: the row is read once more, and one that holds exactly what was written, at the version
   * that write gives, is the write.
   */
  private async saved(
    scope: PreferenceScope,
    value: PreferencesWrite,
    expectedVersion: number | null,
    events: readonly ResolvedPreferenceEvent[]
  ): Promise<boolean> {
    try {
      return await checkedAwait(this.save(scope, value, expectedVersion), OWNER)
    } catch (error) {
      if (
        !isStoreFailure(error) ||
        !(await checkedAwait(this.isApplied(scope, value, expectedVersion, events), OWNER))
      ) {
        throw error
      }
      return true
    }
  }

  private async isApplied(
    scope: PreferenceScope,
    value: PreferencesWrite,
    expectedVersion: number | null,
    events: readonly ResolvedPreferenceEvent[]
  ): Promise<boolean> {
    let row: PreferenceRow | undefined
    try {
      row = await checkedAwait(this.load(scope, events, true), OWNER)
    } catch {
      // A reload that fails leaves the row unknown, so the failure of the write is the one reported.
    }
    const isNext = expectedVersion === null || row?.version === expectedVersion + 1
    return (
      row !== undefined &&
      isNext &&
      row.updatedAt === value.updatedAt &&
      holdsOverrides(row, value.overrides)
    )
  }

  /**
   * Reports a failed store call. The store is host code, so the realm is judged once it has run,
   * however it ended: its refusal is never reported as the store's failure.
   */
  private judge(failure: { cause: unknown } | undefined): void {
    assertStandardRealmRoot(OWNER)
    if (failure) {
      throw new NotificationException(
        'PREFERENCE_STORE_UNAVAILABLE',
        { providerName: this.storeName() },
        failure
      )
    }
  }

  /**
   * One entry per channel that changed, naming who and which events, never the whole matrix.
   * The change is stored by now, so a failed write does not stop the other channels' entries.
   *
   * @throws NotificationException `PREFERENCE_AUDIT_FAILED` when `audit.swallowErrors` is `false`.
   */
  private async audit(scope: PreferenceScope, changed: ChangedCells): Promise<void> {
    const failures: unknown[] = []
    for (const [channel, events] of changed) {
      try {
        await checkedAwait(this.auditChannel(scope, channel, events), OWNER)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw storedButNotAudited(failures[0])
    }
  }

  /** Writes the entry of one channel; `writeAudit` decides what a failure becomes. */
  private auditChannel(
    scope: PreferenceScope,
    channel: PreferenceChannel,
    events: readonly string[]
  ): Promise<void> {
    const entry = (): NotificationLogEntry => {
      const mask = this.options.audit.maskRecipient
      return preferenceEntry(scope, channel, events, this.storeName(), mask)
    }
    return writeAudit(
      () => this.auditLog.create(entry()),
      this.options.audit.swallowErrors,
      (error) => {
        this.auditWarning.warn(error)
      },
      OWNER
    )
  }
}

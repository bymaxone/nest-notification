/**
 * @fileoverview `InboxService`: the per-user list of in-app notifications.
 * @layer application
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import type { InboxItemView } from '../../shared/types/inbox.types'
import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_INBOX_ANNOUNCER,
  BYMAX_NOTIFICATION_INBOX_STORE,
  BYMAX_NOTIFICATION_OPTIONS
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type { IInboxAnnouncer, InboxAnnouncement } from '../interfaces/inbox-announcer.interface'
import type {
  IInboxStore,
  InboxItem,
  InboxStoreListParams
} from '../interfaces/inbox-store.interface'
import type {
  InboxConfig,
  InboxListInput,
  InboxMarkReadInput,
  InboxMarkResult,
  InboxPage,
  InboxPublishInput,
  InboxPublishResult,
  InboxScope,
  InboxUnreadCount
} from '../interfaces/inbox.interface'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import { NotificationPreferencesService } from '../preferences/notification-preferences.service'
import { refusalOf } from '../preferences/preference-gate'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { refuseInput } from '../utils/bounded-list'
import { readHostName } from '../utils/host-name'
import { isLibraryError } from '../utils/is-library-error'
import { nullProto, readName } from '../utils/read-options'
import { assertStandardRealmRoot, checkedAwait, ownChecked } from '../utils/realm-root'
import { assertIdentifies } from '../utils/tenant-scope'
import { InboxAnnouncements } from './inbox-announcements'
import { countOf, itemsOf } from './inbox-answer'
import { cursorOf, idOfCursor, isItemId } from './inbox-cursor'
import { contentOf, newItemId, newView } from './inbox-item'
import type { InboxContent } from './inbox-item'
import type { ResolvedInbox } from './inbox-options'

const OWNER = 'InboxService'

/** The page size when `list` is not given one. */
export const DEFAULT_LIMIT = 20

/** The largest page `list` answers. */
export const MAX_LIMIT = 100

const { AUDIT_LOG_FAILED } = NOTIFICATION_ERROR_CODES

/** The longest `tenantId` or `userId` of an inbox. */
export const MAX_ID_LENGTH = 128

/** The most ids one `markRead` takes. */
export const MAX_MARK_IDS = 100

/** What an audit entry of the inbox says beyond who and when. */
type AuditFacts = Pick<NotificationLogEntry, 'channel' | 'verb' | 'purpose' | 'metadata'>

/** What one configured inbox is made of. */
interface Configured {
  inbox: ResolvedInbox
  store: IInboxStore
}

function nameOf(store: IInboxStore): string {
  return readHostName(() => store.name)
}

/** The refusal of a parameter; `field` names it and its value is not echoed. */
function invalid(field: string): NotificationException {
  return new NotificationException('INVALID_QUERY', { field })
}

/** The fields of an input, each read once. */
function fieldsOf<T extends InboxScope>(input: T): Partial<Record<keyof T, unknown>> {
  if (typeof input !== 'object' || input === null) {
    throw invalid('input')
  }
  return input as Partial<Record<keyof T, unknown>>
}

function identifier(label: string, value: unknown): string {
  assertIdentifies(OWNER, label, value as string)
  if ((value as string).length > MAX_ID_LENGTH) {
    throw refuseInput(OWNER, label, `longer than ${String(MAX_ID_LENGTH)} characters`)
  }
  return value as string
}

/** The validated scope of a call. */
function scopeOf(tenantId: unknown, userId: unknown): InboxScope {
  return { tenantId: identifier('tenantId', tenantId), userId: identifier('userId', userId) }
}

/** The page size: refused above the bound, never cut down to it. */
function limitOf(value: unknown): number {
  if (value === undefined) {
    return DEFAULT_LIMIT
  }
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw invalid('limit')
  }
  if ((value as number) > MAX_LIMIT) {
    throw new NotificationException('LIMIT_EXCEEDED', { field: 'limit', max: MAX_LIMIT })
  }
  return value as number
}

function beforeIdOf(scope: InboxScope, cursor: unknown): string | undefined {
  if (cursor === undefined) {
    return undefined
  }
  const id = idOfCursor(scope.tenantId, scope.userId, cursor)
  if (id === undefined) {
    throw invalid('cursor')
  }
  return id
}

function unreadOnlyOf(value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean') {
    throw invalid('isUnreadOnly')
  }
  return value === true
}

/** The ids of a `markRead`, copied once; each names an item. */
function idsOf(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw invalid('ids')
  }
  const length: number = value.length
  if (!Number.isInteger(length) || length < 1) {
    throw invalid('ids')
  }
  if (length > MAX_MARK_IDS) {
    throw new NotificationException('LIMIT_EXCEEDED', { field: 'ids', max: MAX_MARK_IDS })
  }
  return Array.from({ length }, (_, index) => {
    const id = readName(value, index)
    if (!isItemId(id)) {
      throw invalid('ids')
    }
    return id
  })
}

function isStoreFailure(error: unknown): boolean {
  return (
    isLibraryError(error) &&
    (error as NotificationException).code === NOTIFICATION_ERROR_CODES.INBOX_STORE_UNAVAILABLE
  )
}

/** The instant before which an item does not exist. */
function notBeforeOf({ retentionSeconds }: ResolvedInbox): number {
  return Date.now() - retentionSeconds * 1000
}

/** A user's in-app inbox. Every method but `describeConfig` is scoped to one tenant and user. */
@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name)
  /** @internal */
  private readonly auditWarning = new AuditWriteWarning(this.logger, 'inbox')
  private readonly announcements: InboxAnnouncements | undefined

  /**
   * @param options - The resolved, frozen module options.
   * @param store - The configured inbox store; absent without the `inbox` option.
   * @param auditLog - The audit-log repository (no-op when none configured).
   * @param announcer - The live seam, when the option names one.
   * @param preferences - Asked about a publish that carries `preference`.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_INBOX_STORE)
    private readonly store: IInboxStore | null | undefined,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    private readonly auditLog: INotificationLogRepository,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_INBOX_ANNOUNCER)
    announcer?: IInboxAnnouncer | null,
    @Optional()
    @Inject(NotificationPreferencesService)
    private readonly preferences?: NotificationPreferencesService
  ) {
    this.announcements = announcer ? new InboxAnnouncements(announcer, this.logger) : undefined
  }

  /**
   * How the inbox is configured. Never throws for a missing option.
   *
   * @returns The bounds and the store's name, or `isConfigured: false` with every value `null`.
   */
  describeConfig(): InboxConfig {
    const { inbox } = this.options
    const store = inbox ? this.store : null
    return {
      isConfigured: Boolean(store),
      store: store ? nameOf(store) : null,
      maxItemsPerUser: inbox?.maxItemsPerUser ?? null,
      retentionSeconds: inbox?.retentionSeconds ?? null,
      hasAnnouncer: Boolean(store && this.announcements),
      defaultLimit: store ? DEFAULT_LIMIT : null,
      maxLimit: store ? MAX_LIMIT : null
    }
  }

  /**
   * One page of a user's inbox, newest first.
   *
   * @param input - Whose inbox, and which page.
   * @returns The items, the cursor of the next page and the unread count.
   * @throws NotificationException `INBOX_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY` (limit, cursor or isUnreadOnly), `LIMIT_EXCEEDED` or `INBOX_STORE_UNAVAILABLE`.
   */
  list(input: InboxListInput): Promise<InboxPage> {
    return ownChecked(this.page(input), OWNER)
  }

  /**
   * How many of a user's items are unread.
   *
   * @param input - Whose inbox.
   * @returns The count.
   * @throws NotificationException `INBOX_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY` or `INBOX_STORE_UNAVAILABLE`.
   */
  countUnread(input: InboxScope): Promise<InboxUnreadCount> {
    return ownChecked(this.counted(input), OWNER)
  }

  /**
   * Stores a new item, removing the oldest ones beyond the bound, then announces it.
   *
   * @param input - The item and whose it is. A server-side call: never take the recipient from a
   * client.
   * @returns The id, or `isSkipped` when the user switched `in_app` off for `preference.event`.
   * @throws NotificationException `INBOX_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY`, `INBOX_INVALID_ITEM`, `PREFERENCE_STORE_UNAVAILABLE`,
   * `INBOX_STORE_UNAVAILABLE` or `INBOX_AUDIT_FAILED` (only when `audit.swallowErrors` is `false`;
   * `details.isApplied` says whether the item was stored).
   */
  publish(input: InboxPublishInput): Promise<InboxPublishResult> {
    return ownChecked(this.published(input), OWNER)
  }

  /**
   * Marks the given items read. An id the inbox does not hold, or an item already read, is left.
   *
   * @param input - Whose inbox, and which items.
   * @returns How many changed, and the unread count read afterwards.
   * @throws NotificationException `INBOX_NOT_CONFIGURED`, `INVALID_SCOPE_IDENTIFIER`,
   * `INVALID_QUERY`, `LIMIT_EXCEEDED`, `INBOX_STORE_UNAVAILABLE` (`details.isApplied` when the
   * items were marked and the count could not be read) or `INBOX_AUDIT_FAILED`.
   */
  markRead(input: InboxMarkReadInput): Promise<InboxMarkResult> {
    return ownChecked(this.marked(input), OWNER)
  }

  /**
   * Marks every unread item read.
   *
   * @param input - Whose inbox.
   * @returns How many changed, and the unread count read afterwards, which a concurrent publish
   * may have raised above zero.
   * @throws NotificationException As {@link markRead}, without the refusals of `ids`.
   */
  markAllRead(input: InboxScope): Promise<InboxMarkResult> {
    return ownChecked(this.allMarked(input), OWNER)
  }

  private async published(input: InboxPublishInput): Promise<InboxPublishResult> {
    const { inbox } = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const content = contentOf(fields)
    const preference: unknown = fields.preference
    if (
      preference !== undefined &&
      (await checkedAwait(this.isSwitchedOff(scope, preference), OWNER))
    ) {
      return checkedAwait(this.skipped(scope, content), OWNER)
    }
    const createdAt = Date.now()
    const id = newItemId(createdAt)
    const item: InboxItem = { ...newView(id, content, createdAt), ...scope }
    await checkedAwait(
      this.ask(
        (store) => store.append(item, inbox.maxItemsPerUser, inbox.retentionSeconds),
        () => undefined
      ),
      OWNER
    )
    const facts: AuditFacts = {
      channel: 'in_app',
      verb: 'inbox_published',
      purpose: content.type,
      metadata: { itemId: id }
    }
    const failure = await checkedAwait(this.audit(scope, facts, true), OWNER)
    // Built again, not shared with the store's copy: the announcer is host code too.
    const view = newView(id, content, createdAt)
    await checkedAwait(this.announceCreated(scope, view, notBeforeOf(inbox)), OWNER)
    if (failure) {
      throw failure
    }
    return { id, isSkipped: false }
  }

  /** Whether the user refuses `in_app` for the event of `preference`. */
  private async isSwitchedOff(scope: InboxScope, preference: unknown): Promise<boolean> {
    const ref =
      typeof preference === 'object' && preference !== null
        ? { userId: scope.userId, event: readName(preference, 'event') }
        : preference
    const refused = await checkedAwait(
      refusalOf({
        service: this.preferences,
        options: this.options,
        logger: this.logger,
        preference: ref,
        tenantId: scope.tenantId,
        channel: 'in_app',
        owner: OWNER
      }),
      OWNER
    )
    return refused !== undefined
  }

  /** Records a publish the user's preferences refused: nothing is stored or announced. */
  private async skipped(scope: InboxScope, content: InboxContent): Promise<InboxPublishResult> {
    const facts: AuditFacts = { channel: 'in_app', verb: 'skipped', purpose: content.type }
    const failure = await checkedAwait(this.audit(scope, facts, false), OWNER)
    if (failure) {
      throw failure
    }
    return { id: null, isSkipped: true }
  }

  private async marked(input: InboxMarkReadInput): Promise<InboxMarkResult> {
    const { inbox } = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const ids = idsOf(fields.ids)
    const notBefore = notBeforeOf(inbox)
    const updated = await checkedAwait(
      this.ask(
        (store) => store.markRead(scope.tenantId, scope.userId, ids, Date.now(), notBefore),
        countOf
      ),
      OWNER
    )
    return checkedAwait(this.settled(scope, 'read', updated, notBefore), OWNER)
  }

  private async allMarked(input: InboxScope): Promise<InboxMarkResult> {
    const { inbox } = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const notBefore = notBeforeOf(inbox)
    const updated = await checkedAwait(
      this.ask(
        (store) => store.markAllRead(scope.tenantId, scope.userId, Date.now(), notBefore),
        countOf
      ),
      OWNER
    )
    return checkedAwait(this.settled(scope, 'all_read', updated, notBefore), OWNER)
  }

  /** What follows a mark that is stored: its audit entry, the unread count and the announcement. */
  private async settled(
    scope: InboxScope,
    kind: 'read' | 'all_read',
    updated: number,
    notBefore: number
  ): Promise<InboxMarkResult> {
    const verb = kind === 'read' ? 'inbox_read' : 'inbox_all_read'
    const facts: AuditFacts = { channel: 'in_app', verb, metadata: { count: updated } }
    const failure = await checkedAwait(this.audit(scope, facts, true), OWNER)
    let unread: number
    try {
      unread = await checkedAwait(this.unreadAfterWrite(scope, notBefore), OWNER)
    } catch (error) {
      // The lost entry is told first: nothing else would report it.
      throw failure && isStoreFailure(error) ? failure : error
    }
    if (updated > 0) {
      await checkedAwait(this.announce({ ...scope, kind, unread }), OWNER)
    }
    if (failure) {
      throw failure
    }
    return { updated, unread }
  }

  /** The unread count of a mark: its failure says the items were marked. */
  private async unreadAfterWrite(scope: InboxScope, notBefore: number): Promise<number> {
    try {
      return await checkedAwait(this.unreadOf(scope, notBefore), OWNER)
    } catch (error) {
      if (!isStoreFailure(error)) {
        throw error
      }
      throw new NotificationException(
        'INBOX_STORE_UNAVAILABLE',
        { providerName: this.storeName(), isApplied: true },
        { cause: (error as NotificationException).cause }
      )
    }
  }

  /** Announces a stored item. Without its unread count there is nothing to say: it is logged. */
  private async announceCreated(
    scope: InboxScope,
    item: InboxItemView,
    notBefore: number
  ): Promise<void> {
    if (!this.announcements) {
      return
    }
    let unread: number
    try {
      unread = await checkedAwait(this.unreadOf(scope, notBefore), OWNER)
    } catch (error) {
      if (!isStoreFailure(error)) {
        throw error
      }
      this.announcements.warn('was not sent because the unread count could not be read')
      return
    }
    await checkedAwait(this.announce({ ...scope, kind: 'created', item, unread }), OWNER)
  }

  private async announce(event: InboxAnnouncement): Promise<void> {
    await checkedAwait(this.announcements?.send(nullProto(event)) as Promise<void>, OWNER)
  }

  /**
   * Writes one entry, and answers the failure to throw once the rest of the write is done; a
   * swallowed failure is warned about and answers nothing.
   */
  private async audit(
    scope: InboxScope,
    facts: AuditFacts,
    isApplied: boolean
  ): Promise<NotificationException | undefined> {
    const entry = (): NotificationLogEntry => ({
      timestamp: Date.now(),
      tenantId: scope.tenantId,
      recipient: this.options.audit.maskRecipient(scope.userId),
      userId: scope.userId,
      providerName: this.storeName(),
      ...facts
    })
    try {
      await checkedAwait(
        writeAudit(
          () => this.auditLog.create(entry()),
          this.options.audit.swallowErrors,
          (error) => {
            this.auditWarning.warn(error)
          },
          OWNER
        ),
        OWNER
      )
      return undefined
    } catch (error) {
      if (!isLibraryError(error) || (error as NotificationException).code !== AUDIT_LOG_FAILED) {
        throw error
      }
      const { cause } = error as NotificationException
      return new NotificationException('INBOX_AUDIT_FAILED', { isApplied }, { cause })
    }
  }

  private storeName(): string {
    return nameOf(this.store as IInboxStore)
  }

  private async page(input: InboxListInput): Promise<InboxPage> {
    const configured = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    const limit = limitOf(fields.limit)
    const beforeId = beforeIdOf(scope, fields.cursor)
    const notBefore = notBeforeOf(configured.inbox)
    const params = nullProto<InboxStoreListParams>({
      // One more than asked, which is how the last page is known.
      limit: limit + 1,
      ...(beforeId === undefined ? {} : { beforeId }),
      isUnreadOnly: unreadOnlyOf(fields.isUnreadOnly),
      notBefore
    })
    const found = await checkedAwait(
      this.ask(
        (store) => store.list(scope.tenantId, scope.userId, params),
        (answer) => itemsOf(answer, params.limit, scope)
      ),
      OWNER
    )
    const items = found.slice(0, limit)
    const last = found.length > limit ? items[limit - 1] : undefined
    return {
      items,
      nextCursor: last ? cursorOf(scope.tenantId, scope.userId, last.id) : null,
      unread: await checkedAwait(this.unreadOf(scope, notBefore), OWNER)
    }
  }

  private async counted(input: InboxScope): Promise<InboxUnreadCount> {
    const { inbox } = this.require()
    const fields = fieldsOf(input)
    const scope = scopeOf(fields.tenantId, fields.userId)
    return { unread: await checkedAwait(this.unreadOf(scope, notBeforeOf(inbox)), OWNER) }
  }

  private unreadOf(scope: InboxScope, notBefore: number): Promise<number> {
    return this.ask((store) => store.countUnread(scope.tenantId, scope.userId, notBefore), countOf)
  }

  private require(): Configured {
    const { inbox } = this.options
    if (!inbox || !this.store) {
      throw new NotificationException('INBOX_NOT_CONFIGURED')
    }
    return { inbox, store: this.store }
  }

  /**
   * Calls the store and reads its answer; any failure of either becomes `INBOX_STORE_UNAVAILABLE`.
   * The store is host code, so the realm is judged once it has run, however it ended.
   */
  private async ask<T>(
    call: (store: IInboxStore) => Promise<unknown>,
    read: (answer: unknown) => T
  ): Promise<T> {
    const { store } = this.require()
    let result: T | undefined
    let failure: { cause: unknown } | undefined
    try {
      result = read(await checkedAwait(call(store), OWNER))
    } catch (cause) {
      failure = { cause }
    }
    assertStandardRealmRoot(OWNER)
    if (failure) {
      throw new NotificationException(
        'INBOX_STORE_UNAVAILABLE',
        { providerName: nameOf(store) },
        failure
      )
    }
    return result as T
  }
}

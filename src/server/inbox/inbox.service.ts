/**
 * @fileoverview `InboxService`: the per-user list of in-app notifications.
 * @layer application
 */

import { Inject, Injectable, Optional } from '@nestjs/common'

import {
  BYMAX_NOTIFICATION_INBOX_STORE,
  BYMAX_NOTIFICATION_OPTIONS
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type { IInboxStore, InboxStoreListParams } from '../interfaces/inbox-store.interface'
import type {
  InboxConfig,
  InboxListInput,
  InboxPage,
  InboxScope,
  InboxUnreadCount
} from '../interfaces/inbox.interface'
import { refuseInput } from '../utils/bounded-list'
import { readHostName } from '../utils/host-name'
import { nullProto } from '../utils/read-options'
import { assertStandardRealmRoot, checkedAwait, ownChecked } from '../utils/realm-root'
import { assertIdentifies } from '../utils/tenant-scope'
import { countOf, itemsOf } from './inbox-answer'
import { cursorOf, idOfCursor } from './inbox-cursor'
import type { ResolvedInbox } from './inbox-options'

const OWNER = 'InboxService'

/** The page size when `list` is not given one. */
export const DEFAULT_LIMIT = 20

/** The largest page `list` answers. */
export const MAX_LIMIT = 100

/** The longest `tenantId` or `userId` of an inbox. */
export const MAX_ID_LENGTH = 128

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

/** The instant before which an item does not exist. */
function notBeforeOf({ retentionSeconds }: ResolvedInbox): number {
  return Date.now() - retentionSeconds * 1000
}

/** Reads a user's in-app inbox. Every method is scoped to one tenant and user. */
@Injectable()
export class InboxService {
  /**
   * @param options - The resolved, frozen module options.
   * @param store - The configured inbox store; absent without the `inbox` option.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_INBOX_STORE)
    private readonly store?: IInboxStore | null
  ) {}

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
      hasAnnouncer: false,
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

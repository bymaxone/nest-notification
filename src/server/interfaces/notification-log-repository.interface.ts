/**
 * @fileoverview Audit-log repository contract (`INotificationLogRepository`).
 * @layer domain
 *
 * Optional compliance/audit sink. The consumer owns persistence (Postgres, Mongo,
 * ClickHouse, BigQuery, …); the library only describes the entry shape.
 */

import type { NotificationErrorCode } from '../../shared/constants/error-codes'
import type { NotificationChannel } from '../../shared/types/notification-channel.types'
import type { PushFailureReason } from '../../shared/types/push.types'

/** Event verb recorded on a {@link NotificationLogEntry}. */
export type NotificationLogVerb =
  | 'sent'
  | 'generated'
  | 'verified'
  | 'failed'
  | 'cooldown_blocked'
  | 'max_attempts_exceeded'
  | 'skipped'
  | 'preferences_changed'
  | 'inbox_published'
  | 'inbox_read'
  | 'inbox_all_read'
  | 'push_device_registered'
  | 'push_device_unregistered'

/** The channel of an entry: a delivery channel, or `in_app`, which preferences and the inbox name. */
export type NotificationLogChannel = NotificationChannel | 'in_app'

/** How far an audited action has got. `requested` is written before the action is performed. */
export type NotificationLogOutcome = 'requested' | 'succeeded' | 'failed'

/** Who performed an audited action, from the host's verified context. */
export interface NotificationLogActor {
  /** The actor's id. */
  id: string
  /** The plane the actor acts on, when the library has one. */
  plane?: string
  /** The tenant the actor acts in. */
  tenantId?: string
}

/** A single audit-log entry. */
export interface NotificationLogEntry {
  /** Event time as a Unix timestamp in milliseconds. */
  timestamp: number
  /**
   * Basic SMTP reply code of a failed delivery, when the provider's answer
   * carried exactly one. Recorded for sends that withhold the provider's text:
   * the code is independent of the message body, so it diagnoses the failure
   * without disclosing anything the body held.
   */
  deliveryStatus?: number
  /**
   * RFC 3463 enhanced status code (`5.7.1`, `5.2.2`, …) of a failed delivery,
   * when the provider's answer carried exactly one. Distinguishes failures a
   * basic `550` cannot — a content rejection from a blocked sender.
   */
  deliveryEnhancedStatus?: string
  /**
   * How long the provider call took, in whole milliseconds, from handing it the message to its
   * answer or its failure. Filled for e-mail and push sends that reached the provider.
   */
  durationMs?: number
  /**
   * The library's own code for a failed send (`notification.<name>`), never provider text. Filled for
   * e-mail and push sends that failed.
   */
  errorCode?: NotificationErrorCode
  /**
   * How many tokens of a push send failed for each reason, counts only: no token and no provider
   * text. Filled for a push send in which at least one token failed. Unlike `metadata`, a
   * repository keeps it.
   */
  pushReasons?: Readonly<Partial<Record<PushFailureReason, number>>>
  /**
   * Tenant the event belongs to. `''` on an entry of `NotificationAuditInterceptor` that no
   * `tenantIdResolver` answered for; `metadata.claimedTenantId` then keeps the caller's value,
   * unless it is blank, over 128 characters, not well-formed UTF-16 or holds a control character.
   * `null` on an entry of the platform itself, which belongs to no tenant: only
   * `EmailService.sendPlatformTemplate` writes one, and a repository keeps it apart from every
   * tenant's entries.
   */
  tenantId: string | null
  /** Channel the event occurred on. */
  channel: NotificationLogChannel
  /** What happened. */
  verb: NotificationLogVerb
  /** Recipient identifier (email/phone/userId) — masked when the consumer configures a masker. */
  recipient: string
  /** OTP purpose, or the email template name. */
  purpose?: string
  /** Provider name used (`resend`, `twilio`, `fcm`, …). */
  providerName: string
  /** Provider-returned message id, for correlation. */
  messageId?: string
  /** Failure message only — NEVER a stack trace (avoids PII / vulnerability leakage). */
  errorMessage?: string
  /** Associated user id, when known. */
  userId?: string
  /** Arbitrary caller metadata. */
  metadata?: Record<string, unknown>
  /**
   * What was done, as `<lib>.<object>.<verb>`, on an entry of an audited action. A sink that does
   * not know the field ignores it: every field above stays filled.
   */
  action?: string
  /** How far the action has got, on an entry of an audited action. */
  outcome?: NotificationLogOutcome
  /** Who performed the action, on an entry of an audited action. */
  actor?: NotificationLogActor
  /** What the action was done to, such as a `deviceId`; never a credential. */
  target?: string
  /** What the entry adds about the action. It holds no secret and no credential. */
  details?: Record<string, unknown>
}

/**
 * Notification audit-log repository.
 *
 * Records successful send/generate/verify calls and failures. Writes are
 * fire-and-forget — gated by the channel's `audit.swallowErrors` setting.
 */
export interface INotificationLogRepository {
  /**
   * Persists one audit entry.
   *
   * @param entry - The entry to record.
   */
  create(entry: NotificationLogEntry): Promise<void>

  /** Repository name (e.g. `'prisma'`, `'noop'`). */
  readonly name: string
}

/**
 * What an entry is for. A `delivery` entry records a message handed to, or refused by, a
 * provider, or a step of an OTP. An `activity` entry records a change a user or an operator made.
 */
export type NotificationLogClass = 'delivery' | 'activity'

/** What a {@link INotificationLogReader} is asked for. */
export interface NotificationLogQuery {
  /** The tenant to read, or `null` for the platform-wide list (only a platform method passes it). */
  tenantId: string | null
  /** Which list to read: a real send is never mixed with activity. */
  entryClass: NotificationLogClass
  /** Only these channels, when given. */
  channels?: readonly NotificationLogChannel[]
  /** Only these verbs, when given. */
  verbs?: readonly NotificationLogVerb[]
  /** Only this template name or OTP purpose (exact match), when given. */
  purpose?: string
  /** Start of the window, epoch milliseconds, inclusive. */
  from: number
  /** End of the window, epoch milliseconds, exclusive. */
  to: number
  /** The most entries to return. */
  limit: number
  /** The `nextCursor` of the previous page, when reading on. */
  cursor?: string
}

/** One page of entries, newest first. */
export interface NotificationLogPage {
  /** The entries of the page. */
  items: NotificationLogEntry[]
  /** Pass as `cursor` to read on, or `null` after the last page. */
  nextCursor: string | null
}

/**
 * Optional read side of an audit repository. It is separate from {@link INotificationLogRepository}
 * so a repository written before it keeps compiling.
 */
export interface INotificationLogReader {
  /**
   * What the repository keeps, so an operator can read the bounds off it: how long an entry is
   * held and how many delivery entries one tenant holds. Read-only and optional: a reader that
   * leaves it out is described with both bounds unknown.
   */
  readonly limits?: Readonly<{ retentionSeconds: number; maxEntriesPerTenant: number }>
  /**
   * Reads one page of entries, newest first.
   *
   * @param params - What to read.
   * @returns The page.
   * @throws NotificationException (`INVALID_QUERY`) When `cursor` is not one this reader issued.
   */
  query(params: NotificationLogQuery): Promise<NotificationLogPage>
  /**
   * Reads one page of the entries of the platform itself (those written with `tenantId: null`),
   * newest first. They are in no tenant's list and not in the list `query` answers for
   * `tenantId: null`, which holds the entries of the tenants. Optional: a reader that leaves it out
   * holds none, and a caller treats its absence as "platform entries are not readable here".
   *
   * @param params - What to read; the same fields as {@link NotificationLogQuery} without a tenant.
   * @returns The page.
   * @throws NotificationException (`INVALID_QUERY`) When `cursor` is not one this reader issued.
   */
  listPlatformEntries?(params: Omit<NotificationLogQuery, 'tenantId'>): Promise<NotificationLogPage>
}

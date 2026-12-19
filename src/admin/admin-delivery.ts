/**
 * @fileoverview Maps an audit entry to the delivery record an operator sees.
 * @layer admin
 */

import type { NotificationLogEntry, NotificationLogVerb } from '@bymax-one/nest-notification'
import type { PushFailureReason } from '@bymax-one/nest-notification/shared'

import type { AdminDeliveryChannel, AdminDeliveryResult, DeliveryRecord } from './admin.types'

/** The closed set of push failure reasons; a record built over the type names every member. */
const PUSH_REASONS: Readonly<Record<PushFailureReason, true>> = {
  token_unregistered: true,
  token_invalid: true,
  message_too_big: true,
  rate_limited: true,
  provider_unavailable: true,
  credentials: true,
  unknown: true
}

/** The verbs of a result, for the channels that have them. */
const SENT_VERBS: readonly NotificationLogVerb[] = ['sent', 'generated']
const FAILED_VERBS: readonly NotificationLogVerb[] = [
  'failed',
  'cooldown_blocked',
  'max_attempts_exceeded'
]
const OTP_ONLY: ReadonlySet<NotificationLogVerb> = new Set([
  'generated',
  'cooldown_blocked',
  'max_attempts_exceeded'
])

/** The verbs that answer a result filter, or every delivery verb when there is none. */
export function verbsFor(result: AdminDeliveryResult | undefined): NotificationLogVerb[] {
  if (result === 'sent') {
    return [...SENT_VERBS]
  }
  if (result === 'failed') {
    return [...FAILED_VERBS]
  }
  return [...SENT_VERBS, ...FAILED_VERBS]
}

/** How many characters of a recipient that is not an address stay visible. */
const KEPT_TAIL = 6

/**
 * Hides a recipient again on read: an address keeps its first character and its domain, anything
 * else its last six characters. Masking a masked value answers it unchanged. A push entry names a
 * device count, not a person, and stays as it is.
 */
export function maskForRead(channel: AdminDeliveryChannel, recipient: string): string {
  if (channel === 'push' && /^devices:\d+$/.test(recipient)) {
    return recipient
  }
  const at = recipient.lastIndexOf('@')
  if (at === -1) {
    return [...recipient].slice(-KEPT_TAIL).join('')
  }
  const [first = ''] = [...recipient.slice(0, at)]
  return `${first === '*' ? '' : first}***${recipient.slice(at)}`
}

/**
 * The failed tokens of a push entry by reason, read from the counts the send recorded. Only a
 * reason of the closed set with a positive whole count is kept; nothing countable answers `null`.
 */
function pushReasonsOf(entry: NotificationLogEntry): Readonly<Record<string, number>> | null {
  const reasons: unknown = entry.channel === 'push' ? entry.pushReasons : undefined
  if (typeof reasons !== 'object' || reasons === null || Array.isArray(reasons)) {
    return null
  }
  const kept = Object.entries(reasons).filter(
    ([reason, count]) =>
      Object.hasOwn(PUSH_REASONS, reason) && Number.isSafeInteger(count) && count > 0
  )
  return kept.length === 0 ? null : Object.fromEntries(kept)
}

/** The result of an entry, or `undefined` for a verb that is no delivery result. */
function resultOf(entry: NotificationLogEntry): AdminDeliveryResult | undefined {
  if (OTP_ONLY.has(entry.verb) && entry.channel !== 'otp') {
    return undefined
  }
  if (SENT_VERBS.includes(entry.verb)) {
    return 'sent'
  }
  return FAILED_VERBS.includes(entry.verb) ? 'failed' : undefined
}

/**
 * Maps one entry.
 * @returns The record, or `undefined` for an entry that is not a delivery of a channel this list
 *   covers. The entry's message, metadata, message id, user id and actor never reach the record.
 */
export function toDeliveryRecord(
  entry: NotificationLogEntry,
  isPlatform: boolean
): DeliveryRecord | undefined {
  const channel = entry.channel
  const result = resultOf(entry)
  if ((channel !== 'email' && channel !== 'push' && channel !== 'otp') || result === undefined) {
    return undefined
  }
  return {
    at: entry.timestamp,
    channel,
    template: entry.purpose ?? null,
    maskedRecipient: maskForRead(channel, entry.recipient),
    result,
    durationMs: entry.durationMs ?? null,
    errorCode: entry.errorCode ?? null,
    provider: entry.providerName,
    deliveryStatus: entry.deliveryStatus ?? null,
    pushReasons: pushReasonsOf(entry),
    ...(isPlatform ? { tenantId: entry.tenantId } : {})
  }
}

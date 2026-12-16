/**
 * @fileoverview Checks a log query before any reader runs it.
 * @layer domain
 *
 * Every reader (the in-memory one, a Redis one, a host's) refuses the same malformed query the
 * same way, so a caller sees one behaviour. A refusal names the field, never its value.
 */

import { NotificationException } from '../errors'
import { INBOX_ITEM_TYPE } from '../inbox/inbox-item'
import type {
  NotificationLogChannel,
  NotificationLogClass,
  NotificationLogQuery
} from '../interfaces/notification-log-repository.interface'
import { PUSH_CATEGORY } from '../push/push-user-input'
import { NOTIFICATION_LOG_VERB_CLASS } from './notification-log-class'
import { assertIdentifies, purposeProblem } from './tenant-scope'

/** The most entries one page holds. */
export const MAX_LOG_PAGE_SIZE = 100

const OWNER = 'NotificationLogReader'
const CLASSES: readonly NotificationLogClass[] = ['delivery', 'activity']
const CHANNELS: readonly NotificationLogChannel[] = ['email', 'otp', 'sms', 'push', 'in_app']
const VERBS: readonly string[] = Object.keys(NOTIFICATION_LOG_VERB_CLASS)

/** The refusal of a field. */
function invalid(field: string): NotificationException {
  return new NotificationException('INVALID_QUERY', { field })
}

/**
 * Whether a writer can record `value` as the `purpose` of an entry: an OTP purpose, a push category
 * or an inbox item type. The filter is built from the writers' own rules, so it refuses a value no
 * entry can hold and never one an entry does.
 */
function isRecordablePurpose(value: unknown): boolean {
  return (
    purposeProblem(value) === undefined ||
    (typeof value === 'string' && (PUSH_CATEGORY.test(value) || INBOX_ITEM_TYPE.test(value)))
  )
}

/** Asserts that `value` is a non-empty array whose members are all in `allowed`. */
function assertMembers(field: string, value: unknown, allowed: readonly string[]): void {
  const isListed =
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((member) => typeof member === 'string' && allowed.includes(member))
  if (!isListed) {
    throw invalid(field)
  }
}

/** Asserts that `value` is a safe integer, for a time bound. */
function assertInstant(field: string, value: unknown): void {
  if (!Number.isSafeInteger(value)) {
    throw invalid(field)
  }
}

/** Asserts the page size: a positive integer within {@link MAX_LOG_PAGE_SIZE}. */
function assertLimit(value: unknown): void {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw invalid('limit')
  }
  if ((value as number) > MAX_LOG_PAGE_SIZE) {
    throw new NotificationException('LIMIT_EXCEEDED', { field: 'limit', max: MAX_LOG_PAGE_SIZE })
  }
}

/**
 * Asserts that a query can be run.
 *
 * @param query - The query, as the caller built it.
 * @throws NotificationException `INVALID_QUERY` for a malformed field (named, never echoed),
 *   `LIMIT_EXCEEDED` for a limit above {@link MAX_LOG_PAGE_SIZE}, `INVALID_SCOPE_IDENTIFIER` for a
 *   tenant id that cannot identify a tenant.
 */
export function assertLogQuery(query: NotificationLogQuery): void {
  if (typeof query !== 'object' || query === null) {
    throw invalid('query')
  }
  if (query.tenantId !== null) {
    assertIdentifies(OWNER, 'tenantId', query.tenantId)
  }
  assertMembers('entryClass', [query.entryClass], CLASSES)
  if (query.channels !== undefined) {
    assertMembers('channels', query.channels, CHANNELS)
  }
  if (query.verbs !== undefined) {
    assertMembers('verbs', query.verbs, VERBS)
  }
  if (query.purpose !== undefined && !isRecordablePurpose(query.purpose)) {
    throw invalid('purpose')
  }
  assertInstant('from', query.from)
  assertInstant('to', query.to)
  if (query.from >= query.to) {
    throw invalid('to')
  }
  assertLimit(query.limit)
  if (query.cursor !== undefined && typeof query.cursor !== 'string') {
    throw invalid('cursor')
  }
}

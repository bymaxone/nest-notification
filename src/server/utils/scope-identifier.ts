/**
 * @fileoverview A `tenantId` or `userId` of bounded length, for the services that store by both.
 * @layer utils
 */

import { refuseInput } from './bounded-list'
import { assertIdentifies } from './tenant-scope'

/** The longest `tenantId` or `userId` of a stored record. */
export const MAX_ID_LENGTH = 128

/**
 * @param owner - Component quoted in the refusal.
 * @param label - Parameter name quoted in the refusal.
 * @param value - The candidate identifier.
 * @returns The identifier.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for a value that is not a non-blank
 * string of at most {@link MAX_ID_LENGTH} characters, well-formed UTF-16 and without control characters.
 */
export function scopeIdentifier(owner: string, label: string, value: unknown): string {
  assertIdentifies(owner, label, value as string)
  if ((value as string).length > MAX_ID_LENGTH) {
    throw refuseInput(owner, label, `longer than ${String(MAX_ID_LENGTH)} characters`)
  }
  return value as string
}

/**
 * The `userId` an audit entry may carry: absent, or an identifier under the same rule as every
 * stored `userId`.
 *
 * @param owner - Component quoted in the refusal.
 * @param value - The candidate, or `undefined` when the call names no user.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for a value that is present and is not
 * an identifier {@link scopeIdentifier} accepts.
 */
export function assertAuditUserId(owner: string, value: unknown): void {
  if (value !== undefined) {
    scopeIdentifier(owner, 'userId', value)
  }
}

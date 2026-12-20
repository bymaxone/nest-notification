/**
 * @fileoverview Rejects a tenant, recipient or purpose value that cannot scope an OTP.
 * @layer domain
 *
 * Two places need this and they are not the same boundary, which is why it lives
 * here rather than inside either of them: the storage key derivation, where a blank
 * component collapses distinct callers into one namespace, and the audit interceptor,
 * where a blank tenant files an event under a scope shared with every other blank.
 *
 * The `typeof` check is not redundant with the declared parameter type. Both call
 * sites sit where a value crosses from consumer code, and there the declared `string`
 * is a contract this library states rather than one the caller is obliged to honour —
 * a `null` claim or a numeric database id type-checks at their call site and arrives
 * here regardless. It would be defensive padding on an internal call, where the
 * compiler carries the type end to end; it is not one here.
 *
 * The refusal is a `NotificationException` rather than a bare `Error`: it reaches a
 * consumer through every `IOtpStorage` method, and this library's contract is that a
 * consumer branches on `code` to localize. A raw throw from a storage utility would
 * surface as an untyped 500 carrying an internal message, where the condition is a
 * bad request the caller can act on.
 */

import { NotificationException } from '../errors/notification-exception'
import { hasEscapedCharacter } from './audit-escape'

/** C0 and C1 control characters and DEL: a newline in an identifier forges a log record. */
const CONTROL_CHARACTER = /\p{Cc}/u

/** Under the `u` flag a surrogate pair is one code point, so only an unpaired surrogate matches. */
const UNPAIRED_SURROGATE = /\p{Cs}/u

/**
 * Whether a string is well-formed UTF-16. UTF-8 writes every unpaired surrogate as U+FFFD, so
 * two strings that differ only there are one key once hashed or sent to a store.
 *
 * @param value - The string to check.
 * @returns `false` when it holds an unpaired surrogate.
 */
export function isWellFormed(value: string): boolean {
  return !UNPAIRED_SURROGATE.test(value)
}

/**
 * Builds the refusal, carrying the same facts in `details`, in the response message and in
 * the error's own `message`.
 *
 * The duplication is deliberate. `details` is what a consumer branches on, and the
 * error's `message` is what survives when the exception becomes another exception's `cause`:
 * the cause sanitizer keeps `name`, `message`, `stack` and a nested `cause`, and
 * drops `details` along with every other property. Without the message the boundary
 * and the parameter would be unreadable from anywhere the refusal is wrapped — which
 * is every path through the audit interceptor.
 *
 * Neither field carries the offending value, only the boundary, the parameter and the
 * reason. Both are serialized outward, and the value is the one thing that must not be.
 *
 * @param owner - Boundary that refused.
 * @param label - Parameter that failed.
 * @param reason - Why it failed, in a fixed vocabulary.
 * @returns The exception to throw.
 */
function refuse(owner: string, label: string, reason: string): NotificationException {
  const message = `[${owner}] ${label} ${reason}`
  return new NotificationException(
    'INVALID_SCOPE_IDENTIFIER',
    { boundary: owner, parameter: label, reason },
    { message }
  )
}

/**
 * Asserts that a value can identify a tenant or a recipient.
 *
 * `details` names the boundary and what was wrong with the value, never the value
 * itself: it is serialized into the HTTP response, and a tenant id or a recipient is
 * exactly what must not be echoed back there.
 *
 * @param owner - Component quoted in `details`, to name the failing boundary.
 * @param label - Parameter name quoted in `details`.
 * @param value - The candidate value.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` when the value is not a
 *   string, is empty or whitespace-only, contains a control character or another character the
 *   audit log rewrites (a line or paragraph separator, a bidirectional control), or is not
 *   well-formed UTF-16.
 */
export function assertIdentifies(owner: string, label: string, value: unknown): void {
  if (typeof value !== 'string') {
    throw refuse(owner, label, `expected a string, received ${typeof value}`)
  }
  if (value.trim() === '') {
    throw refuse(owner, label, 'empty or whitespace-only')
  }
  // The audit escaper decides what is rewritten, and an identifier it would rewrite is refused here:
  // the trail then holds the identifier as it was given, and two ids never become one text.
  if (hasEscapedCharacter(value)) {
    throw refuse(
      owner,
      label,
      CONTROL_CHARACTER.test(value)
        ? 'contains a control character'
        : 'contains a character the audit log rewrites'
    )
  }
  assertWellFormedId(owner, label, value)
}

/**
 * Asserts that a string is well-formed UTF-16, and nothing else about it. A log write calls this
 * for a tenant id: a blank id is still recorded (the audit interceptor writes `''` when no
 * resolver answered), but two ill-formed ids that differ only in an unpaired surrogate hash to one
 * key, so neither is accepted.
 *
 * @param owner - Component quoted in `details`, to name the failing boundary.
 * @param label - Parameter name quoted in `details`.
 * @param value - The candidate value.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for a value that is not a string or is
 *   not well-formed, never carrying the value.
 */
export function assertWellFormedId(owner: string, label: string, value: string): void {
  // The pattern coerces what it tests, so `null` would read as the text "null" and pass.
  if (typeof value !== 'string') {
    throw refuse(owner, label, `expected a string, received ${typeof value}`)
  }
  if (!isWellFormed(value)) {
    throw refuse(owner, label, 'is not well-formed UTF-16')
  }
}

/** The longest purpose a scope accepts. */
export const MAX_PURPOSE_LENGTH = 64

/** What a purpose is made of: ASCII letters and digits, colon, underscore and hyphen. */
const PURPOSE_CHARACTERS = /^[A-Za-z0-9:_-]+$/

/**
 * Why `value` cannot be a purpose, or `undefined` when it can.
 *
 * A purpose is a short name the host chooses, part of every storage key, of the audit entry and of
 * the template data: non-empty, at most {@link MAX_PURPOSE_LENGTH} characters, from `A-Z a-z 0-9 : _ -`.
 * Anything else (a control character that forges a log record, a glob character that makes a key
 * pattern unreliable, an unbounded length) is not a name. The reason is in a fixed vocabulary and
 * never carries the value.
 *
 * @param value - The candidate purpose.
 * @returns The reason it is refused, or `undefined`.
 */
export function purposeProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return `expected a string, received ${typeof value}`
  }
  if (value === '') {
    return 'empty'
  }
  if (value.length > MAX_PURPOSE_LENGTH) {
    return `longer than ${String(MAX_PURPOSE_LENGTH)} characters`
  }
  return PURPOSE_CHARACTERS.test(value)
    ? undefined
    : 'contains a character outside A-Z a-z 0-9 : _ -'
}

/**
 * Whether a value can be the `purpose` of an audit entry: a string of 1 to {@link MAX_PURPOSE_LENGTH}
 * characters that the audit log would not rewrite. The OTP purpose, the push category and the inbox
 * item type each declare that bound (64); an e-mail template name declares none, so this is the
 * rule that bounds it. The recording boundary and the reader's `purpose` filter both use it, so an
 * entry's purpose is either absent or findable by that exact text.
 *
 * @param value - The candidate purpose.
 * @returns `true` when an entry may hold it and a filter may name it.
 */
export function isRecordablePurpose(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value.length <= MAX_PURPOSE_LENGTH &&
    !hasEscapedCharacter(value)
  )
}

/**
 * Asserts that a purpose is registered: one of the canonical purposes or a key of `perPurpose`. The
 * refusal names the boundary and the parameter, never the value.
 *
 * @param owner - Component quoted in `details`, to name the failing boundary.
 * @param value - The purpose, already known to be a plain name.
 * @param isRegistered - The resolved options' membership test.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` when the purpose is not registered.
 */
export function assertRegisteredPurpose(
  owner: string,
  value: string,
  isRegistered: (purpose: string) => boolean
): void {
  if (!isRegistered(value)) {
    throw refuse(owner, 'purpose', 'not a registered purpose')
  }
}

/**
 * Asserts that a value can be a purpose. The refusal names the boundary and the parameter, never
 * the value: it is serialized into the HTTP response.
 *
 * @param owner - Component quoted in `details`, to name the failing boundary.
 * @param value - The candidate purpose.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` when {@link purposeProblem} finds a reason.
 */
export function assertPurpose(owner: string, value: string): void {
  const problem = purposeProblem(value)
  if (problem !== undefined) {
    throw refuse(owner, 'purpose', problem)
  }
}

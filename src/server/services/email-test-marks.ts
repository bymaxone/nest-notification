/**
 * @fileoverview Checks the two marks a test send carries: the subject prefix and the audit mark.
 * A refusal names the field and never the value.
 * @layer application
 */

import { NotificationException } from '../errors/notification-exception'
import type { EmailAuditMark } from './email-inputs'

/** The longest subject prefix, in characters. */
export const MAX_SUBJECT_PREFIX_LENGTH = 32

/** Whether `value` holds a C0 or C1 control character, DEL, or a Unicode line or paragraph separator. */
function hasControl(value: string): boolean {
  return value.split('').some((character) => {
    const code = character.charCodeAt(0)
    return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029
  })
}

/** The refusal of a field. */
function refuse(field: string): NotificationException {
  return new NotificationException('INVALID_QUERY', { field })
}

/**
 * Asserts a subject prefix: a non-empty string of at most 32 characters with no control character.
 *
 * @param value - What the caller gave.
 * @returns The prefix.
 * @throws NotificationException `INVALID_QUERY` naming `subjectPrefix`.
 */
export function assertSubjectPrefix(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value.length > MAX_SUBJECT_PREFIX_LENGTH ||
    hasControl(value)
  ) {
    throw refuse('subjectPrefix')
  }
  return value
}

/**
 * Asserts a dispatch hook: a function.
 *
 * @param value - What the caller gave.
 * @returns The hook.
 * @throws NotificationException `INVALID_QUERY` naming `beforeDispatch`.
 */
export function assertDispatchHook(value: unknown): () => void {
  if (typeof value !== 'function') {
    throw refuse('beforeDispatch')
  }
  return value as () => void
}

/**
 * Asserts an audit mark: an object with the one own data property `isTest` equal to `true`.
 *
 * @param value - What the caller gave.
 * @returns A fresh `{ isTest: true }`, so the caller's object never reaches the audit entry.
 * @throws NotificationException `INVALID_QUERY` naming `auditMetadata`.
 */
export function assertAuditMark(value: unknown): EmailAuditMark {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw refuse('auditMetadata')
  }
  const keys = Reflect.ownKeys(value)
  const held = Object.getOwnPropertyDescriptor(value, 'isTest')
  if (keys.length !== 1 || held === undefined || held.value !== true) {
    throw refuse('auditMetadata')
  }
  return { isTest: true }
}

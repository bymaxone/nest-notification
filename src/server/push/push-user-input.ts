/**
 * @fileoverview Reads the category of a send to a user.
 * @layer utils
 */

import { refuseInput } from '../utils/bounded-list'

/** What a category looks like: it is recorded as the `purpose` of the audit entry. */
export const PUSH_CATEGORY = /^[a-z0-9_.-]{1,64}$/

/**
 * @param owner - The component that reads, for the refusal.
 * @param value - The category the caller gave, or `undefined`.
 * @returns The category, or `undefined` when none was given.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for anything but 1 to 64 characters of
 * `a-z`, `0-9`, `_`, `.` and `-`. The refusal never carries the value.
 */
export function readCategory(owner: string, value: unknown): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string' || !PUSH_CATEGORY.test(value)) {
    throw refuseInput(owner, 'category', 'must be 1 to 64 characters of a-z, 0-9, _, . and -')
  }
  return value
}

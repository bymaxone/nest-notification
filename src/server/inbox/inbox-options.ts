/**
 * @fileoverview The `inbox` option: read once, validated and resolved.
 * @layer application
 */

import { assertIntegerAtLeast, assertObject, received } from '../config/option-numbers'
import type { InboxOptions } from '../interfaces/inbox.interface'
import { readOptionKeys } from '../utils/read-options'

/** The newest items a user keeps when the option does not say. */
export const DEFAULT_MAX_ITEMS = 200

/** The most items a user can be configured to keep. */
export const MAX_ITEMS_CEILING = 1000

/** Ninety days. */
export const DEFAULT_RETENTION_SECONDS = 7_776_000

/** The longest retention whose milliseconds are still exact. */
export const MAX_RETENTION_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1000)

/** Every key of the `inbox` section. */
export const INBOX_KEYS = [
  'store',
  'maxItemsPerUser',
  'retentionSeconds'
] as const satisfies readonly (keyof InboxOptions)[]

/** The resolved bounds of the inbox. */
export interface ResolvedInbox {
  maxItemsPerUser: number
  retentionSeconds: number
}

/**
 * @param inbox - The section as the host gave it.
 * @returns A plain copy with each key read once.
 */
export function readInboxOptions(inbox: InboxOptions): InboxOptions {
  return readOptionKeys(inbox, INBOX_KEYS)
}

/** Refuses a bound outside 1 to `max`; nothing is clamped. */
function assertBound(path: string, value: unknown, max: number): void {
  assertIntegerAtLeast(path, value, 1)
  if (value !== undefined && (value as number) > max) {
    throw new Error(
      `[BymaxNotificationModule] options.${path} must be at most ${String(max)}, got ${received(value)}`
    )
  }
}

/**
 * @param inbox - The section, already read.
 * @throws Error Naming the option that is missing or out of bounds.
 */
export function validateInboxOptions(inbox: InboxOptions): void {
  assertObject('inbox', inbox)
  if (!inbox.store) {
    throw new Error(
      "[BymaxNotificationModule] options.inbox.store is required when 'inbox' is configured"
    )
  }
  assertBound('inbox.maxItemsPerUser', inbox.maxItemsPerUser, MAX_ITEMS_CEILING)
  assertBound('inbox.retentionSeconds', inbox.retentionSeconds, MAX_RETENTION_SECONDS)
}

/**
 * @param inbox - The section, already validated.
 * @returns The bounds with every default spelled out.
 */
export function resolveInbox(inbox: InboxOptions): ResolvedInbox {
  return {
    maxItemsPerUser: inbox.maxItemsPerUser ?? DEFAULT_MAX_ITEMS,
    retentionSeconds: inbox.retentionSeconds ?? DEFAULT_RETENTION_SECONDS
  }
}

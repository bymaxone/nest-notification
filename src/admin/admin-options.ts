/**
 * @fileoverview Resolves and checks the admin options.
 * @layer admin
 */

import { MAX_LOG_PAGE_SIZE } from '@bymax-one/nest-notification'

import {
  DEFAULT_FAILURE_TTL_MS,
  DEFAULT_SUCCESS_TTL_MS,
  DEFAULT_TIMEOUT_MS,
  type TransportVerificationOptions
} from '../server/utils/transport-verification'
import { ADMIN_DEFAULTS } from './admin.constants'
import type { NotificationAdminOptions } from './admin.types'

/** The options with every default applied. */
export interface ResolvedAdminOptions {
  readonly maxWindowMs: number
  readonly defaultLimit: number
  readonly maxLimit: number
  readonly maxPreviewBytes: number
  readonly timeoutMs: number
  readonly verification: TransportVerificationOptions
}

/** A refusal that names the option and never its value. */
function refuse(option: string, rule: string): Error {
  return new Error(`BymaxNotificationAdminModule: ${option} ${rule}`)
}

/** Reads one positive safe integer option, or its default. */
function positive(value: unknown, fallback: number, option: string): number {
  if (value === undefined) {
    return fallback
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw refuse(option, 'must be a positive integer')
  }
  return value
}

/**
 * Resolves the admin options.
 * @param options - What the host passed, or nothing.
 * @returns The options with each default applied.
 * @throws Error naming the option (never its value) when one is not a positive integer, when
 *   `maxLimit` is above `MAX_LOG_PAGE_SIZE`, or when `defaultLimit` is above `maxLimit`.
 */
export function resolveAdminOptions(options: NotificationAdminOptions = {}): ResolvedAdminOptions {
  const maxLimit = positive(options.maxLimit, ADMIN_DEFAULTS.maxLimit, 'maxLimit')
  if (maxLimit > MAX_LOG_PAGE_SIZE) {
    throw refuse('maxLimit', 'must not exceed the log reader page bound')
  }
  const defaultLimit = positive(options.defaultLimit, ADMIN_DEFAULTS.defaultLimit, 'defaultLimit')
  if (defaultLimit > maxLimit) {
    throw refuse('defaultLimit', 'must not exceed maxLimit')
  }
  const health = options.health
  return {
    maxWindowMs: positive(options.maxWindowMs, ADMIN_DEFAULTS.maxWindowMs, 'maxWindowMs'),
    defaultLimit,
    maxLimit,
    maxPreviewBytes: positive(
      options.maxPreviewBytes,
      ADMIN_DEFAULTS.maxPreviewBytes,
      'maxPreviewBytes'
    ),
    timeoutMs: positive(options.timeoutMs, ADMIN_DEFAULTS.timeoutMs, 'timeoutMs'),
    verification: {
      successTtlMs: positive(health?.successTtlMs, DEFAULT_SUCCESS_TTL_MS, 'health.successTtlMs'),
      failureTtlMs: positive(health?.failureTtlMs, DEFAULT_FAILURE_TTL_MS, 'health.failureTtlMs'),
      timeoutMs: positive(health?.timeoutMs, DEFAULT_TIMEOUT_MS, 'health.timeoutMs')
    }
  }
}

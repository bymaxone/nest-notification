/**
 * @fileoverview Checks what a caller sends the admin service. A refusal names the field, never
 * the value.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'

import type { ResolvedAdminOptions } from './admin-options'
import {
  KEY_PATTERN,
  LOCALE_PATTERN,
  MAX_KEY_LENGTH,
  MAX_LOCALE_LENGTH,
  MAX_PREVIEW_VALUE_LENGTH,
  MAX_PREVIEW_VARIABLES,
  MAX_TENANT_ID_LENGTH
} from './admin.constants'
import type {
  AdminDeliveryChannel,
  AdminDeliveryFilters,
  AdminDeliveryResult,
  AdminDeliverySource
} from './admin.types'

/** Whether `value` holds a C0 control character or DEL. */
function hasControl(value: string): boolean {
  return value.split('').some((character) => character < ' ' || character === '\u007f')
}
const CHANNELS: readonly string[] = ['email', 'push', 'otp']
const RESULTS: readonly string[] = ['sent', 'failed']

/** The refusal of a field. */
export function invalidField(field: string): NotificationException {
  return new NotificationException('INVALID_QUERY', { field })
}

/** Asserts a tenant id: non-blank, at most 128 characters, no control character. */
export function assertTenantId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_TENANT_ID_LENGTH ||
    hasControl(value)
  ) {
    throw invalidField('tenantId')
  }
  return value
}

/**
 * Asserts the id of the administrator acting: the rules of a tenant id (non-blank, at most 128
 * characters, no control character), refused under its own field name.
 */
export function assertActorUserId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_TENANT_ID_LENGTH ||
    hasControl(value)
  ) {
    throw invalidField('actorUserId')
  }
  return value
}

/** Asserts a template key or a template filter. */
export function assertKey(field: string, value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_KEY_LENGTH || !KEY_PATTERN.test(value)) {
    throw invalidField(field)
  }
  return value
}

/** Asserts a locale tag, or answers the default when none was given. */
export function resolveLocale(value: unknown, fallback: string): string {
  if (value === undefined) {
    return fallback
  }
  if (
    typeof value !== 'string' ||
    value.length > MAX_LOCALE_LENGTH ||
    !LOCALE_PATTERN.test(value)
  ) {
    throw invalidField('locale')
  }
  return value
}

/** A delivery query after its checks. */
export interface CheckedDeliveryQuery {
  readonly channel: AdminDeliveryChannel | undefined
  readonly result: AdminDeliveryResult | undefined
  readonly template: string | undefined
  readonly from: number
  readonly to: number
  readonly limit: number
  readonly cursor: string | undefined
}

/** Asserts the window, the page size and the filters of a delivery list. */
export function checkDeliveryFilters(
  input: unknown,
  options: ResolvedAdminOptions
): CheckedDeliveryQuery {
  if (typeof input !== 'object' || input === null) {
    throw invalidField('query')
  }
  const filters = input as Partial<Record<keyof AdminDeliveryFilters, unknown>>
  const { from, to, limit, cursor, channel, result, template } = filters
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) {
    throw invalidField(Number.isSafeInteger(from) ? 'to' : 'from')
  }
  const window = (to as number) - (from as number)
  if (window <= 0) {
    throw invalidField('to')
  }
  if (window > options.maxWindowMs) {
    throw new NotificationException('LIMIT_EXCEEDED', {
      field: 'window',
      max: options.maxWindowMs
    })
  }
  if (channel !== undefined && !CHANNELS.includes(channel as string)) {
    throw invalidField('channel')
  }
  if (result !== undefined && !RESULTS.includes(result as string)) {
    throw invalidField('result')
  }
  if (cursor !== undefined && (typeof cursor !== 'string' || cursor === '')) {
    throw invalidField('cursor')
  }
  return {
    channel: channel as AdminDeliveryChannel | undefined,
    result: result as AdminDeliveryResult | undefined,
    template: template === undefined ? undefined : assertKey('template', template),
    from: from as number,
    to: to as number,
    limit: checkLimit(limit, options),
    cursor: cursor as string | undefined
  }
}

/** Asserts a page size: 1 to `maxLimit`; more is refused, never cut down. */
function checkLimit(limit: unknown, options: ResolvedAdminOptions): number {
  if (limit === undefined) {
    return options.defaultLimit
  }
  if (!Number.isSafeInteger(limit) || (limit as number) < 1) {
    throw invalidField('limit')
  }
  if ((limit as number) > options.maxLimit) {
    throw new NotificationException('LIMIT_EXCEEDED', { field: 'limit', max: options.maxLimit })
  }
  return limit as number
}

/** Asserts preview variables: a plain object of at most 50 string values of at most 2,000 characters. */
export function checkVariables(value: unknown): ReadonlyMap<string, string> {
  if (value === undefined) {
    return new Map()
  }
  if (value === null) {
    throw invalidField('variables')
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw invalidField('variables')
  }
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > MAX_PREVIEW_VARIABLES) {
    throw new NotificationException('LIMIT_EXCEEDED', {
      field: 'variables',
      max: MAX_PREVIEW_VARIABLES
    })
  }
  const checked = new Map<string, string>()
  for (const [name, entry] of entries) {
    assertKey('variables', name)
    if (typeof entry !== 'string') {
      throw invalidField('variables')
    }
    if (entry.length > MAX_PREVIEW_VALUE_LENGTH) {
      throw new NotificationException('LIMIT_EXCEEDED', {
        field: 'variables',
        max: MAX_PREVIEW_VALUE_LENGTH
      })
    }
    checked.set(name, entry)
  }
  return checked
}

/** Whose entries a platform listing reads; absent is every tenant's. */
export function assertSource(value: unknown): AdminDeliverySource {
  if (value === undefined || value === 'tenants') {
    return 'tenants'
  }
  if (value === 'platform') {
    return value
  }
  throw invalidField('source')
}

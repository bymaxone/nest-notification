/**
 * @fileoverview Reads what `register` and `unregister` are given into a validated copy, once.
 * @layer utils
 */

import type { PushPlatform } from '../../shared/types/push.types'
import { NotificationException } from '../errors/notification-exception'
import { hasEscapedCharacter } from '../utils/audit-escape'
import { refuseInput } from '../utils/bounded-list'
import { MAX_PUSH_TOKEN_LENGTH } from '../utils/push-send-input'
import { readName } from '../utils/read-options'
import { scopeIdentifier } from '../utils/scope-identifier'
import { isWellFormed } from '../utils/tenant-scope'

/** Shortest accepted device token. No provider issues one shorter. */
export const MIN_DEVICE_TOKEN_LENGTH = 16

/** Longest accepted device token: the bound `PushService` sends under. */
export const MAX_DEVICE_TOKEN_LENGTH = MAX_PUSH_TOKEN_LENGTH

/** Longest accepted label, after trimming. */
export const MAX_DEVICE_LABEL_LENGTH = 64

const OWNER = 'PushDeviceService'
const PLATFORMS: readonly string[] = ['ios', 'android', 'web']
/** A `deviceId`: {@link DEVICE_ID_LENGTH} lower-case hex characters. */
const DEVICE_ID = /^[0-9a-f]{16}$/

/** What a validated registration holds. */
export interface DeviceRegistration {
  readonly tenantId: string
  readonly userId: string
  readonly token: string
  readonly platform: PushPlatform
  readonly label?: string
}

/** What a validated unregistration holds: exactly one of `token` or `deviceId`. */
export type DeviceUnregistration =
  | { readonly tenantId: string; readonly userId: string; readonly token: string }
  | { readonly tenantId: string; readonly userId: string; readonly deviceId: string }

/** The refusal of a device field: it names the parameter and the reason, never the value. */
function invalid(parameter: string, reason: string): NotificationException {
  return new NotificationException(
    'PUSH_INVALID_DEVICE',
    { boundary: OWNER, parameter, reason },
    { message: `[${OWNER}] ${parameter} ${reason}` }
  )
}

/**
 * The C0 controls and DEL, which no token and no label holds: a control character that is not one
 * of the C1 range, written as the class of what is neither a non-control nor a C1 character.
 */
const CONTROL = /[^\P{Cc}\x80-\x9f]/u

/** Whether a string holds a control character, which no token and no label holds. */
function hasControl(value: string): boolean {
  return CONTROL.test(value)
}

function tokenOf(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('token', 'must be a string')
  }
  if (value.length < MIN_DEVICE_TOKEN_LENGTH || value.length > MAX_DEVICE_TOKEN_LENGTH) {
    throw invalid(
      'token',
      `must be ${String(MIN_DEVICE_TOKEN_LENGTH)} to ${String(MAX_DEVICE_TOKEN_LENGTH)} characters`
    )
  }
  // The store refuses a token the audit log would rewrite (C1 controls, bidirectional controls), so
  // the service refuses the same set here, as a client error before any entry is written.
  if (!isWellFormed(value) || /\s/u.test(value) || hasEscapedCharacter(value)) {
    throw invalid('token', 'must be well-formed text without whitespace or control characters')
  }
  return value
}

function platformOf(value: unknown): PushPlatform {
  if (typeof value !== 'string' || !PLATFORMS.includes(value)) {
    throw invalid('platform', 'must be ios, android or web')
  }
  return value as PushPlatform
}

function labelOf(value: unknown): string {
  if (typeof value !== 'string') {
    throw invalid('label', 'must be a string')
  }
  const label = value.trim()
  if (label.length === 0 || label.length > MAX_DEVICE_LABEL_LENGTH) {
    throw invalid('label', `must be 1 to ${String(MAX_DEVICE_LABEL_LENGTH)} characters`)
  }
  if (!isWellFormed(label) || hasControl(label)) {
    throw invalid('label', 'must be well-formed text without control characters')
  }
  return label
}

function inputObject(input: unknown): object {
  if (typeof input !== 'object' || input === null) {
    throw refuseInput(OWNER, 'input', 'expected an object')
  }
  return input
}

/**
 * @param input - What the caller gave to `register`.
 * @returns A copy, each field read once and judged.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for the tenant or the user,
 * `PUSH_INVALID_DEVICE` for the token, the platform or the label; neither carries the value.
 */
export function registrationOf(input: unknown): DeviceRegistration {
  const source = inputObject(input)
  const tenantId = scopeIdentifier(OWNER, 'tenantId', readName(source, 'tenantId'))
  const userId = scopeIdentifier(OWNER, 'userId', readName(source, 'userId'))
  const token = tokenOf(readName(source, 'token'))
  const platform = platformOf(readName(source, 'platform'))
  const label = readName(source, 'label')
  return label === undefined
    ? { tenantId, userId, token, platform }
    : { tenantId, userId, token, platform, label: labelOf(label) }
}

/**
 * @param input - What the caller gave to `unregister`.
 * @returns A copy that holds exactly one of `token` or `deviceId`.
 * @throws NotificationException as {@link registrationOf}, and `PUSH_INVALID_DEVICE` unless exactly one is given.
 */
export function unregistrationOf(input: unknown): DeviceUnregistration {
  const source = inputObject(input)
  const tenantId = scopeIdentifier(OWNER, 'tenantId', readName(source, 'tenantId'))
  const userId = scopeIdentifier(OWNER, 'userId', readName(source, 'userId'))
  const byCredential = readName(source, 'token')
  const deviceId = readName(source, 'deviceId')
  const isByCredential = byCredential !== undefined
  if (isByCredential === (deviceId !== undefined)) {
    throw invalid('token', 'exactly one of token or deviceId is required')
  }
  if (isByCredential) {
    return { tenantId, userId, token: tokenOf(byCredential) }
  }
  if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) {
    throw invalid('deviceId', 'must be a device id as read')
  }
  return { tenantId, userId, deviceId }
}

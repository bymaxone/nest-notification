/**
 * @fileoverview Eager validation of `BymaxNotificationModuleOptions`.
 * @layer application
 *
 * Fails fast with a clear, actionable message for every malformed option, so a
 * misconfiguration surfaces at module construction rather than at first use. No
 * schema library (zod/class-validator) — the rules are simple and explicit.
 */

import { NotificationException } from '../errors/notification-exception'
import { validateInboxOptions } from '../inbox/inbox-options'
import type {
  BymaxNotificationModuleOptions,
  AuditOptions,
  EmailChannelOptions,
  OtpChannelOptions,
  PushChannelOptions
} from '../interfaces/notification-module-options.interface'
import { validatePreferencesOptions } from '../preferences/preference-catalogue'
import { validatePushDevicesOptions } from '../push/push-device-options'
import { MIN_CODE_SECRET_BYTES } from '../utils/code-digest'
import { isPlainOrClassInstance } from '../utils/read-options'
import { purposeProblem } from '../utils/tenant-scope'
import { OTP_MAX_LENGTH, OTP_MIN_LENGTH, VALID_CODE_TYPES } from './default-options'
import {
  assertDurationAtMost,
  assertFiniteAbove,
  assertFiniteAtLeast,
  assertIntegerAtLeast,
  assertBoolean,
  assertFunction,
  assertObject,
  received
} from './option-numbers'

// Read from the global once, when the module loads: this serialises a name for a message.
const stringify = JSON.stringify

/** Refuses options, or a section read before any other check, that is not an object. */
function assertSections(options: BymaxNotificationModuleOptions): void {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new Error('[BymaxNotificationModule] options must be an object')
  }
  if ((options.audit as unknown) === null) {
    throw new Error('[BymaxNotificationModule] options.audit must be an object')
  }
  const group: unknown = options.global
  if (
    group !== undefined &&
    (typeof group !== 'object' || group === null || Array.isArray(group))
  ) {
    throw new Error('[BymaxNotificationModule] options.global must be an object')
  }
}

/**
 * Validates module options, throwing on the first problem found.
 *
 * @param options - The consumer-supplied module options.
 * @throws Error When no channel is configured, a channel is malformed, or an
 * unsupported (`sms`) channel is requested.
 * @throws NotificationException With `OTP_INVALID_LENGTH` when `otp.defaultLength` is out of range.
 */
export function validateOptions(options: BymaxNotificationModuleOptions): void {
  assertSections(options)
  if (!options.email && !options.otp && !options.sms && !options.push) {
    throw new Error(
      '[BymaxNotificationModule] At least one channel must be configured (email, otp, sms, or push)'
    )
  }

  if (options.sms) {
    throw new Error(
      "[BymaxNotificationModule] SMS channel is not yet implemented. Remove 'sms' from options."
    )
  }

  const resolver: unknown = options.global?.tenantIdResolver
  if (resolver !== undefined && typeof resolver !== 'function') {
    throw new Error('[BymaxNotificationModule] options.global.tenantIdResolver must be a function')
  }

  if (options.email) {
    validateEmailOptions(options.email)
  }

  if (options.push) {
    validatePushOptions(options.push)
  }

  if (options.otp) {
    validateOtpOptions(options.otp)
  }

  if (options.audit) {
    validateAuditOptions(options.audit)
  }

  if (options.preferences !== undefined) {
    validatePreferencesOptions(options.preferences)
  }

  if (options.inbox !== undefined) {
    validateInboxOptions(options.inbox)
  }
}

/** Validates the audit section. A `null` for an option whose default is weaker is refused. */
function validateAuditOptions(audit: AuditOptions): void {
  if (!audit.repository) {
    throw new Error(
      "[BymaxNotificationModule] options.audit.repository is required when 'audit' is configured"
    )
  }
  assertBoolean('audit.swallowErrors', audit.swallowErrors)
  assertFunction('audit.maskRecipient', audit.maskRecipient)
}

/** Validates the push channel section. */
function validatePushOptions(push: PushChannelOptions): void {
  if (!push.provider) {
    throw new Error(
      "[BymaxNotificationModule] options.push.provider is required when 'push' is configured"
    )
  }
  if (
    push.defaultTtlSeconds !== undefined &&
    (!Number.isSafeInteger(push.defaultTtlSeconds) || push.defaultTtlSeconds < 0)
  ) {
    throw new Error(
      '[BymaxNotificationModule] options.push.defaultTtlSeconds must be a non-negative integer'
    )
  }
  if (push.devices !== undefined) {
    validatePushDevicesOptions(push.devices)
  }
}

/** Validates the email channel section. */
function validateEmailOptions(email: EmailChannelOptions): void {
  if (!email.provider) {
    throw new Error(
      "[BymaxNotificationModule] options.email.provider is required when 'email' is configured"
    )
  }
  if (typeof email.defaultFrom !== 'string' || email.defaultFrom.trim() === '') {
    throw new Error(
      '[BymaxNotificationModule] options.email.defaultFrom must be a non-empty string'
    )
  }
  if (!email.defaultFrom.includes('@')) {
    throw new Error(
      '[BymaxNotificationModule] options.email.defaultFrom does not look like an email'
    )
  }
  if (
    email.maxRecipients !== undefined &&
    (!Number.isSafeInteger(email.maxRecipients) || email.maxRecipients < 1)
  ) {
    throw new Error(
      '[BymaxNotificationModule] options.email.maxRecipients must be a positive integer'
    )
  }
  assertFiniteAtLeast('email.maxAttachmentBytes', email.maxAttachmentBytes, 0)
}

/**
 * Validates `otp.codeSecret`. A weak secret would let a reader of the store test a guess
 * against a stored digest, so it is refused at startup. The message never echoes the value.
 */
function validateCodeSecret(secret: unknown): void {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < MIN_CODE_SECRET_BYTES) {
    throw new Error(
      `[BymaxNotificationModule] options.otp.codeSecret must be a string of at least ${String(MIN_CODE_SECRET_BYTES)} bytes`
    )
  }
}

/**
 * Throws `OTP_INVALID_LENGTH` unless `length` is absent or an integer in the supported range. The
 * message names the option, and the details hold the allowed range and, for a number, the number:
 * anything else is named by kind, because it may be a secret.
 */
function assertCodeLength(path: string, length: unknown): void {
  if (length === undefined) {
    return
  }
  if (
    !Number.isInteger(length) ||
    (length as number) < OTP_MIN_LENGTH ||
    (length as number) > OTP_MAX_LENGTH
  ) {
    const allowed = `${OTP_MIN_LENGTH}-${OTP_MAX_LENGTH}`
    const message = `[BymaxNotificationModule] options.${path} must be an integer from ${String(OTP_MIN_LENGTH)} to ${String(OTP_MAX_LENGTH)}, got ${received(length)}`
    throw new NotificationException(
      'OTP_INVALID_LENGTH',
      { provided: typeof length === 'number' ? length : received(length), allowed },
      { message }
    )
  }
}

/** Refuses a code type that is not one of the supported ones; `undefined` is not set. */
function assertCodeType(path: string, codeType: unknown): void {
  if (codeType !== undefined && !VALID_CODE_TYPES.includes(codeType as never)) {
    throw new Error(
      `[BymaxNotificationModule] options.${path} must be one of: ${VALID_CODE_TYPES.join(', ')}`
    )
  }
}

/** Validates the numeric defaults of the OTP channel. */
function validateOtpNumbers(otp: OtpChannelOptions): void {
  assertCodeLength('otp.defaultLength', otp.defaultLength)
  assertFiniteAbove('otp.defaultTtlSeconds', otp.defaultTtlSeconds, 0)
  assertDurationAtMost('otp.defaultTtlSeconds', otp.defaultTtlSeconds)
  assertIntegerAtLeast('otp.defaultMaxAttempts', otp.defaultMaxAttempts, 1)
  assertFiniteAtLeast('otp.resendCooldownSeconds', otp.resendCooldownSeconds, 0)
  assertDurationAtMost('otp.resendCooldownSeconds', otp.resendCooldownSeconds)
}

/** Validates each `perPurpose` entry: the key is a purpose, and every override is a usable number. */
function validatePerPurpose(perPurpose: OtpChannelOptions['perPurpose']): void {
  if (perPurpose !== undefined) {
    assertObject('otp.perPurpose', perPurpose)
    if (!isPlainOrClassInstance(perPurpose)) {
      throw new Error(
        '[BymaxNotificationModule] options.otp.perPurpose must be a plain object or a class instance, got a built-in'
      )
    }
  }
  for (const [key, entry] of Object.entries(perPurpose ?? {})) {
    const problem = purposeProblem(key)
    if (problem !== undefined) {
      throw new Error(
        `[BymaxNotificationModule] options.otp.perPurpose has the key ${stringify(key)}, which is not a valid purpose: ${problem}`
      )
    }
    const path = `otp.perPurpose.${key}`
    assertObject(path, entry)
    assertCodeType(`${path}.codeType`, entry.codeType)
    assertCodeLength(`${path}.length`, entry.length)
    assertFiniteAbove(`${path}.ttlSeconds`, entry.ttlSeconds, 0)
    assertDurationAtMost(`${path}.ttlSeconds`, entry.ttlSeconds)
    assertIntegerAtLeast(`${path}.maxAttempts`, entry.maxAttempts, 1)
    assertFiniteAtLeast(`${path}.resendCooldownSeconds`, entry.resendCooldownSeconds, 0)
    assertDurationAtMost(`${path}.resendCooldownSeconds`, entry.resendCooldownSeconds)
  }
}

/** Validates the OTP channel section. */
function validateOtpOptions(otp: OtpChannelOptions): void {
  if (!otp.storage) {
    throw new Error(
      "[BymaxNotificationModule] options.otp.storage is required when 'otp' is configured"
    )
  }
  validateOtpNumbers(otp)
  if (otp.codeSecret !== undefined) {
    validateCodeSecret(otp.codeSecret)
  }
  assertCodeType('otp.defaultCodeType', otp.defaultCodeType)
  validatePerPurpose(otp.perPurpose)
  assertBoolean('otp.consumeOnVerify', otp.consumeOnVerify)
  assertBoolean('otp.strictPurposes', otp.strictPurposes)
}

/**
 * @fileoverview A copy of the module options that is read once.
 * @layer application
 *
 * Options are validated and then used. A getter or a Proxy on the host's object may answer with a
 * valid value the first time and another afterwards, and the second answer would then be stored
 * without having been checked. The module reads the options once into plain objects, validates
 * those and builds every service from them, so what is checked is what is kept.
 *
 * Only the option sections are read, one level at a time down to each `perPurpose` entry:
 * providers, stores, repositories and resolvers are the host's objects and stay as they are. Each
 * section is read by property access on its known keys (see {@link readOptionKeys}), so a class that
 * supplies its options from the prototype works as a plain object does.
 */

import { readInboxOptions } from '../inbox/inbox-options'
import type {
  AuditOptions,
  BymaxNotificationModuleOptions,
  EmailChannelOptions,
  GlobalOptions,
  OtpChannelOptions,
  OtpPurposeConfig,
  PushChannelOptions
} from '../interfaces/notification-module-options.interface'
import { readPreferencesOptions } from '../preferences/preference-catalogue'
import { readPushDevicesOptions } from '../push/push-device-options'
import {
  isPlainOrClassInstance,
  namesOf,
  nullProto,
  readTyped,
  readOptionKeys
} from '../utils/read-options'

/** A default tag of the email channel. */
type DefaultTag = NonNullable<EmailChannelOptions['defaultTags']>[number]

/** Every key of the options the module takes. */
export const MODULE_KEYS = [
  'global',
  'email',
  'otp',
  'sms',
  'push',
  'audit',
  'preferences',
  'inbox'
] as const satisfies readonly (keyof BymaxNotificationModuleOptions)[]

/**
 * The groups whose omission is the weaker posture (no audit trail, no preference checked): a `null`
 * is refused, not read as omitted.
 */
export const MODULE_WEAKER_WHEN_UNSET = [
  'audit',
  'preferences'
] as const satisfies readonly (keyof BymaxNotificationModuleOptions)[]

/** Every key of a default tag. */
export const TAG_KEYS = ['name', 'value'] as const satisfies readonly (keyof DefaultTag)[]

/** Every key of the `global` section. */
export const GLOBAL_KEYS = [
  'redisNamespace',
  'defaultLocale',
  'tenantIdResolver'
] as const satisfies readonly (keyof GlobalOptions)[]

/** Every key of the `email` section. */
export const EMAIL_KEYS = [
  'provider',
  'defaultFrom',
  'defaultFromName',
  'templateRenderer',
  'defaultReplyTo',
  'defaultTags',
  'maxAttachmentBytes',
  'maxRecipients'
] as const satisfies readonly (keyof EmailChannelOptions)[]

/** Every key of the `push` section. */
export const PUSH_KEYS = [
  'provider',
  'defaultTtlSeconds',
  'devices'
] as const satisfies readonly (keyof PushChannelOptions)[]

/** Every key of the `otp` section. */
export const OTP_KEYS = [
  'storage',
  'defaultLength',
  'defaultCodeType',
  'defaultTtlSeconds',
  'defaultMaxAttempts',
  'resendCooldownSeconds',
  'consumeOnVerify',
  'codeSecret',
  'perPurpose',
  'strictPurposes'
] as const satisfies readonly (keyof OtpChannelOptions)[]

/** Options whose default is the weaker posture (no key, non-strict, not consumed): a `null` is refused, not defaulted. */
export const WEAKER_WHEN_UNSET = [
  'codeSecret',
  'strictPurposes',
  'consumeOnVerify',
  'perPurpose'
] as const satisfies readonly (keyof OtpChannelOptions)[]

/** The same for the global section: no tenant resolver means the payload's tenant is trusted. */
export const GLOBAL_WEAKER_WHEN_UNSET = [
  'tenantIdResolver'
] as const satisfies readonly (keyof GlobalOptions)[]

/** The same for the audit section: errors not swallowed, and recipients masked. */
export const AUDIT_WEAKER_WHEN_UNSET = [
  'swallowErrors',
  'maskRecipient'
] as const satisfies readonly (keyof AuditOptions)[]

/** Every key of a `perPurpose` entry. */
export const PURPOSE_KEYS = [
  'length',
  'codeType',
  'ttlSeconds',
  'maxAttempts',
  'resendCooldownSeconds'
] as const satisfies readonly (keyof OtpPurposeConfig)[]

/** Every key of the `audit` section. */
export const AUDIT_KEYS = [
  'repository',
  'swallowErrors',
  'maskRecipient'
] as const satisfies readonly (keyof AuditOptions)[]

/**
 * The `perPurpose` container, and each entry in it, read once. A built-in is refused here, on the
 * one walk that decides it: a copy is always what validation and resolution see, never the live
 * object, whatever a second walk of the host's prototype chain would answer.
 */
function readPerPurpose<T>(perPurpose: T): T {
  if (typeof perPurpose !== 'object' || perPurpose === null || Array.isArray(perPurpose)) {
    return perPurpose
  }
  if (!isPlainOrClassInstance(perPurpose)) {
    throw new Error(
      '[BymaxNotificationModule] options.otp.perPurpose must be a plain object or a class instance, got a built-in'
    )
  }
  const entries = namesOf(perPurpose).map((key): readonly [string, Partial<OtpPurposeConfig>] => [
    key,
    readOptionKeys(readTyped<Partial<OtpPurposeConfig>>(perPurpose, key), PURPOSE_KEYS)
  ])
  return nullProto(Object.fromEntries(entries) as object) as T
}

/**
 * Reads the options once into plain objects.
 *
 * @param options - The options as the host gave them.
 * @returns Options of the same shape whose sections are fresh plain objects.
 */
export function snapshotOptions(
  options: BymaxNotificationModuleOptions
): BymaxNotificationModuleOptions {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    return options
  }
  const read = readOptionKeys(options, MODULE_KEYS, MODULE_WEAKER_WHEN_UNSET)
  if (read.global !== undefined) {
    read.global = readOptionKeys(read.global, GLOBAL_KEYS, GLOBAL_WEAKER_WHEN_UNSET)
  }
  if (read.email !== undefined) {
    const email = readOptionKeys(read.email, EMAIL_KEYS)
    if (Array.isArray(email.defaultTags)) {
      email.defaultTags = email.defaultTags.map((tag: DefaultTag) => readOptionKeys(tag, TAG_KEYS))
    }
    read.email = email
  }
  if (read.push !== undefined) {
    const push = readOptionKeys(read.push, PUSH_KEYS)
    if (push.devices !== undefined) {
      push.devices = readPushDevicesOptions(push.devices)
    }
    read.push = push
  }
  if (read.audit !== undefined) {
    read.audit = readOptionKeys(read.audit, AUDIT_KEYS, AUDIT_WEAKER_WHEN_UNSET)
  }
  if (read.preferences !== undefined) {
    read.preferences = readPreferencesOptions(read.preferences)
  }
  if (read.inbox !== undefined) {
    read.inbox = readInboxOptions(read.inbox)
  }
  if (read.otp !== undefined) {
    const otp = readOptionKeys(read.otp, OTP_KEYS, WEAKER_WHEN_UNSET)
    if (otp.perPurpose !== undefined) {
      otp.perPurpose = readPerPurpose(otp.perPurpose)
    }
    read.otp = otp
  }
  return read
}

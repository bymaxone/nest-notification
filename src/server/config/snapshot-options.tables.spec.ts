/**
 * @fileoverview Pins the key lists of the options snapshot by exact value. A mutation run does not
 * change a member of an `as const` table, so only an assertion on the whole value keeps each entry
 * in place.
 * @layer application
 */

import {
  AUDIT_KEYS,
  AUDIT_WEAKER_WHEN_UNSET,
  EMAIL_KEYS,
  GLOBAL_KEYS,
  GLOBAL_WEAKER_WHEN_UNSET,
  MODULE_KEYS,
  MODULE_WEAKER_WHEN_UNSET,
  OTP_KEYS,
  PURPOSE_KEYS,
  PUSH_KEYS,
  TAG_KEYS,
  WEAKER_WHEN_UNSET
} from './snapshot-options'

describe('snapshot option key tables', () => {
  // The module option groups read by name; a dropped one is never read from the host.
  it('should list exactly the entries of MODULE_KEYS', () => {
    expect(MODULE_KEYS).toStrictEqual([
      'global',
      'email',
      'otp',
      'sms',
      'push',
      'audit',
      'preferences',
      'inbox'
    ])
  })

  // The module group whose omission weakens the posture: a null is refused.
  it('should list exactly the entries of MODULE_WEAKER_WHEN_UNSET', () => {
    expect(MODULE_WEAKER_WHEN_UNSET).toStrictEqual(['audit', 'preferences'])
  })

  // The default tag fields read by name.
  it('should list exactly the entries of TAG_KEYS', () => {
    expect(TAG_KEYS).toStrictEqual(['name', 'value'])
  })

  // The global section fields read by name.
  it('should list exactly the entries of GLOBAL_KEYS', () => {
    expect(GLOBAL_KEYS).toStrictEqual(['redisNamespace', 'defaultLocale', 'tenantIdResolver'])
  })

  // The email section fields read by name.
  it('should list exactly the entries of EMAIL_KEYS', () => {
    expect(EMAIL_KEYS).toStrictEqual([
      'provider',
      'defaultFrom',
      'defaultFromName',
      'templateRenderer',
      'defaultReplyTo',
      'defaultTags',
      'maxAttachmentBytes',
      'maxRecipients'
    ])
  })

  // The push section fields read by name.
  it('should list exactly the entries of PUSH_KEYS', () => {
    expect(PUSH_KEYS).toStrictEqual(['provider', 'defaultTtlSeconds', 'devices'])
  })

  // The otp section fields read by name.
  it('should list exactly the entries of OTP_KEYS', () => {
    expect(OTP_KEYS).toStrictEqual([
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
    ])
  })

  // The otp options whose omission weakens the posture: a null is refused.
  it('should list exactly the entries of WEAKER_WHEN_UNSET', () => {
    expect(WEAKER_WHEN_UNSET).toStrictEqual([
      'codeSecret',
      'strictPurposes',
      'consumeOnVerify',
      'perPurpose'
    ])
  })

  // The global options whose omission weakens the posture.
  it('should list exactly the entries of GLOBAL_WEAKER_WHEN_UNSET', () => {
    expect(GLOBAL_WEAKER_WHEN_UNSET).toStrictEqual(['tenantIdResolver'])
  })

  // The audit options whose omission weakens the posture.
  it('should list exactly the entries of AUDIT_WEAKER_WHEN_UNSET', () => {
    expect(AUDIT_WEAKER_WHEN_UNSET).toStrictEqual(['swallowErrors', 'maskRecipient'])
  })

  // The perPurpose entry fields read by name.
  it('should list exactly the entries of PURPOSE_KEYS', () => {
    expect(PURPOSE_KEYS).toStrictEqual([
      'length',
      'codeType',
      'ttlSeconds',
      'maxAttempts',
      'resendCooldownSeconds'
    ])
  })

  // The audit section fields read by name.
  it('should list exactly the entries of AUDIT_KEYS', () => {
    expect(AUDIT_KEYS).toStrictEqual(['repository', 'swallowErrors', 'maskRecipient'])
  })
})

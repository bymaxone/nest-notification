/**
 * @fileoverview Pins the OTP, email and audit default tables by exact value. A mutation run does
 * not change a member of an `as const` table, so only an assertion on the whole value keeps each
 * entry in place.
 * @layer server
 */

import {
  DEFAULT_AUDIT_OPTIONS,
  DEFAULT_EMAIL_OPTIONS,
  DEFAULT_GLOBAL_OPTIONS,
  DEFAULT_OTP_OPTIONS
} from './default-options.constants'

describe('default option tables', () => {
  // The global defaults: the Redis namespace and the locale a module falls back to.
  it('should hold exactly the global defaults', () => {
    expect(DEFAULT_GLOBAL_OPTIONS).toStrictEqual({
      redisNamespace: 'notification',
      defaultLocale: 'en'
    })
  })

  // Every default the OTP channel falls back to, with no extra key.
  it('should hold exactly the OTP defaults', () => {
    expect(DEFAULT_OTP_OPTIONS).toStrictEqual({
      defaultLength: 6,
      defaultCodeType: 'numeric',
      defaultTtlSeconds: 600,
      defaultMaxAttempts: 5,
      resendCooldownSeconds: 60,
      consumeOnVerify: false,
      perPurpose: {}
    })
  })

  // Every default the email channel falls back to, with no extra key.
  it('should hold exactly the email defaults', () => {
    expect(DEFAULT_EMAIL_OPTIONS).toStrictEqual({
      defaultTags: [],
      maxAttachmentBytes: 10_485_760,
      maxRecipients: 50
    })
  })

  // The audit default: a write failure is swallowed unless the consumer says otherwise.
  it('should hold exactly the audit defaults', () => {
    expect(DEFAULT_AUDIT_OPTIONS).toStrictEqual({ swallowErrors: true })
  })
})

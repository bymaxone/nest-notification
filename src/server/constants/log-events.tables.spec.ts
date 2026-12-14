/**
 * @fileoverview Pins `NOTIFICATION_LOG_EVENTS` by exact value. The event names are what an
 * operator filters logs by, and a mutation run does not change a member of an `as const` table,
 * so only an assertion on the whole value keeps each entry in place.
 * @layer server
 */

import { NOTIFICATION_LOG_EVENTS } from './log-events.constants'

describe('NOTIFICATION_LOG_EVENTS', () => {
  // The whole table, entry by entry and with no extra key.
  it('should be exactly the published event names', () => {
    expect(NOTIFICATION_LOG_EVENTS).toStrictEqual({
      BOOTSTRAP_OK: 'NOTIFICATION_BOOTSTRAP_OK',
      PLAINTEXT_OTP_CODES: 'NOTIFICATION_PLAINTEXT_OTP_CODES',
      REDIS_NAMESPACE_UNUSED: 'NOTIFICATION_REDIS_NAMESPACE_UNUSED',
      CHANNEL_NOT_USABLE: 'NOTIFICATION_CHANNEL_NOT_USABLE',
      OTP_FAILURES_NOT_CARRIED: 'NOTIFICATION_OTP_FAILURES_NOT_CARRIED',
      OTP_TEMPLATE_NOT_RESOLVED: 'NOTIFICATION_OTP_TEMPLATE_NOT_RESOLVED',
      AUDIT_WRITE_FAILED: 'NOTIFICATION_AUDIT_WRITE_FAILED',
      RESEND_SEND_FAILED: 'NOTIFICATION_RESEND_SEND_FAILED',
      SMTP_SEND_FAILED: 'NOTIFICATION_SMTP_SEND_FAILED',
      PUSH_SEND_FAILED: 'NOTIFICATION_PUSH_SEND_FAILED',
      SMTP_CLOSE_FAILED: 'NOTIFICATION_SMTP_CLOSE_FAILED',
      NOOP_EMAIL: 'NOTIFICATION_NOOP_EMAIL',
      PREFERENCES_NOT_CONFIGURED: 'NOTIFICATION_PREFERENCES_NOT_CONFIGURED',
      INBOX_ANNOUNCE_FAILED: 'NOTIFICATION_INBOX_ANNOUNCE_FAILED'
    })
  })
})

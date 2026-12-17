/**
 * @fileoverview Pins `NOTIFICATION_ERROR_CODES` by exact value. The codes are what a consumer
 * branches on to localize a message, and a mutation run does not change a member of an `as const`
 * table, so only an assertion on the whole value keeps each entry in place.
 * @layer shared
 */

import { NOTIFICATION_ERROR_CODES } from './error-codes'

describe('NOTIFICATION_ERROR_CODES', () => {
  // The whole table, entry by entry and with no extra key: a removed, renamed or added code
  // fails it.
  it('should be exactly the published codes', () => {
    expect(NOTIFICATION_ERROR_CODES).toStrictEqual({
      EMAIL_PROVIDER_NOT_CONFIGURED: 'notification.email_provider_not_configured',
      EMAIL_SEND_FAILED: 'notification.email_send_failed',
      EMAIL_ATTACHMENTS_TOO_LARGE: 'notification.email_attachments_too_large',
      EMAIL_INVALID_RECIPIENT: 'notification.email_invalid_recipient',
      EMAIL_MISSING_BODY: 'notification.email_missing_body',
      TEMPLATE_NOT_FOUND: 'notification.template_not_found',
      TEMPLATE_RENDER_FAILED: 'notification.template_render_failed',
      OTP_STORAGE_NOT_CONFIGURED: 'notification.otp_storage_not_configured',
      OTP_EMAIL_DELIVERY_NOT_CONFIGURED: 'notification.otp_email_delivery_not_configured',
      OTP_MANUAL_DELIVERY_UNAVAILABLE: 'notification.otp_manual_delivery_unavailable',
      OTP_COOLDOWN_ACTIVE: 'notification.otp_cooldown_active',
      OTP_NOT_FOUND: 'notification.otp_not_found',
      OTP_EXPIRED: 'notification.otp_expired',
      OTP_MAX_ATTEMPTS_EXCEEDED: 'notification.otp_max_attempts_exceeded',
      OTP_INVALID_CODE: 'notification.otp_invalid_code',
      OTP_STORAGE_UNAVAILABLE: 'notification.otp_storage_unavailable',
      OTP_STORAGE_FAILED: 'notification.otp_storage_failed',
      OTP_INVALID_LENGTH: 'notification.otp_invalid_length',
      SMS_PROVIDER_NOT_CONFIGURED: 'notification.sms_provider_not_configured',
      SMS_SEND_FAILED: 'notification.sms_send_failed',
      SMS_INVALID_RECIPIENT: 'notification.sms_invalid_recipient',
      PUSH_PROVIDER_NOT_CONFIGURED: 'notification.push_provider_not_configured',
      PUSH_SEND_FAILED: 'notification.push_send_failed',
      AUDIT_LOG_FAILED: 'notification.audit_log_failed',
      CHANNEL_DISABLED: 'notification.channel_disabled',
      INVALID_SCOPE_IDENTIFIER: 'notification.invalid_scope_identifier',
      PREFERENCES_NOT_CONFIGURED: 'notification.preferences_not_configured',
      PREFERENCE_STORE_UNAVAILABLE: 'notification.preference_store_unavailable',
      INVALID_QUERY: 'notification.invalid_query',
      PREFERENCE_LOCKED: 'notification.preference_locked',
      PREFERENCE_CONFLICT: 'notification.preference_conflict',
      PREFERENCE_ROW_FULL: 'notification.preference_row_full',
      PREFERENCE_AUDIT_FAILED: 'notification.preference_audit_failed',
      PREFERENCE_STORED_NOT_READ: 'notification.preference_stored_not_read',
      INBOX_NOT_CONFIGURED: 'notification.inbox_not_configured',
      INBOX_STORE_UNAVAILABLE: 'notification.inbox_store_unavailable',
      LIMIT_EXCEEDED: 'notification.limit_exceeded',
      INBOX_INVALID_ITEM: 'notification.inbox_invalid_item',
      PUSH_DEVICES_NOT_CONFIGURED: 'notification.push_devices_not_configured',
      PUSH_DEVICE_STORE_UNAVAILABLE: 'notification.push_device_store_unavailable',
      PUSH_INVALID_DEVICE: 'notification.push_invalid_device',
      DELIVERY_LOG_NOT_CONFIGURED: 'notification.delivery_log_not_configured',
      TEST_SEND_NOT_CONFIGURED: 'notification.test_send_not_configured',
      TEST_SEND_COOLDOWN_ACTIVE: 'notification.test_send_cooldown_active',
      STORE_UNAVAILABLE: 'notification.store_unavailable',
      NOTIFICATION_AUDIT_FAILED: 'notification.audit_failed'
    })
  })
})

/**
 * @fileoverview Pins the whole `NOTIFICATION_ERROR_DEFINITIONS` catalog by exact value. A mutation
 * run neither removes a property from a constant table nor changes a number in it, so a default
 * message could vanish from an entry, or a status drift, with every test green; consumers read
 * these messages and statuses off every `NotificationException`.
 * @layer domain
 */

import { HttpStatus } from '@nestjs/common'

import { NOTIFICATION_ERROR_DEFINITIONS } from './notification-error-codes'

/**
 * The catalog as published. The codes are written out here rather than read from the shared
 * catalog, so the two cannot drift together unseen.
 */
const EXPECTED_CATALOG = {
  EMAIL_PROVIDER_NOT_CONFIGURED: {
    code: 'notification.email_provider_not_configured',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Email provider not configured'
  },
  EMAIL_SEND_FAILED: {
    code: 'notification.email_send_failed',
    status: HttpStatus.BAD_GATEWAY,
    message: 'Failed to send email'
  },
  EMAIL_ATTACHMENTS_TOO_LARGE: {
    code: 'notification.email_attachments_too_large',
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    message: 'Email attachments exceed size limit'
  },
  EMAIL_INVALID_RECIPIENT: {
    code: 'notification.email_invalid_recipient',
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid recipient email'
  },
  EMAIL_MISSING_BODY: {
    code: 'notification.email_missing_body',
    status: HttpStatus.BAD_REQUEST,
    message: 'Email payload requires either a template or a subject and html body'
  },
  TEMPLATE_NOT_FOUND: {
    code: 'notification.template_not_found',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Email template not found'
  },
  TEMPLATE_RENDER_FAILED: {
    code: 'notification.template_render_failed',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Failed to render email template'
  },
  OTP_STORAGE_NOT_CONFIGURED: {
    code: 'notification.otp_storage_not_configured',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'OTP storage not configured'
  },
  OTP_EMAIL_DELIVERY_NOT_CONFIGURED: {
    code: 'notification.otp_email_delivery_not_configured',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'OTP email delivery requested but email channel not configured'
  },
  OTP_MANUAL_DELIVERY_UNAVAILABLE: {
    code: 'notification.otp_manual_delivery_unavailable',
    status: HttpStatus.BAD_REQUEST,
    message: 'OTP manual delivery is unavailable while otp.codeSecret is set'
  },
  OTP_COOLDOWN_ACTIVE: {
    code: 'notification.otp_cooldown_active',
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'Resend cooldown is active'
  },
  OTP_NOT_FOUND: {
    code: 'notification.otp_not_found',
    status: HttpStatus.NOT_FOUND,
    message: 'OTP not found or expired'
  },
  OTP_EXPIRED: {
    code: 'notification.otp_expired',
    status: HttpStatus.GONE,
    message: 'OTP code expired'
  },
  OTP_MAX_ATTEMPTS_EXCEEDED: {
    code: 'notification.otp_max_attempts_exceeded',
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'Maximum OTP attempts exceeded'
  },
  OTP_STORAGE_UNAVAILABLE: {
    code: 'notification.otp_storage_unavailable',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'OTP storage unavailable'
  },
  OTP_STORAGE_FAILED: {
    code: 'notification.otp_storage_failed',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'OTP storage failed'
  },
  OTP_INVALID_CODE: {
    code: 'notification.otp_invalid_code',
    status: HttpStatus.UNAUTHORIZED,
    message: 'Invalid OTP code'
  },
  OTP_INVALID_LENGTH: {
    code: 'notification.otp_invalid_length',
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid OTP length config'
  },
  SMS_PROVIDER_NOT_CONFIGURED: {
    code: 'notification.sms_provider_not_configured',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'SMS provider not configured'
  },
  SMS_SEND_FAILED: {
    code: 'notification.sms_send_failed',
    status: HttpStatus.BAD_GATEWAY,
    message: 'Failed to send SMS'
  },
  SMS_INVALID_RECIPIENT: {
    code: 'notification.sms_invalid_recipient',
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid phone number'
  },
  PUSH_PROVIDER_NOT_CONFIGURED: {
    code: 'notification.push_provider_not_configured',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Push provider not configured'
  },
  PUSH_SEND_FAILED: {
    code: 'notification.push_send_failed',
    status: HttpStatus.BAD_GATEWAY,
    message: 'Failed to send push notification'
  },
  AUDIT_LOG_FAILED: {
    code: 'notification.audit_log_failed',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Audit log write failed'
  },
  CHANNEL_DISABLED: {
    code: 'notification.channel_disabled',
    status: HttpStatus.NOT_IMPLEMENTED,
    message: 'Channel not enabled in module config'
  },
  INVALID_SCOPE_IDENTIFIER: {
    code: 'notification.invalid_scope_identifier',
    status: HttpStatus.BAD_REQUEST,
    message: 'A tenant, recipient or purpose identifier is not valid'
  },
  PREFERENCES_NOT_CONFIGURED: {
    code: 'notification.preferences_not_configured',
    status: HttpStatus.CONFLICT,
    message: 'Notification preferences are not configured'
  },
  PREFERENCE_STORE_UNAVAILABLE: {
    code: 'notification.preference_store_unavailable',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Preference store unavailable'
  },
  INBOX_NOT_CONFIGURED: {
    code: 'notification.inbox_not_configured',
    status: HttpStatus.CONFLICT,
    message: 'The notification inbox is not configured'
  },
  INBOX_STORE_UNAVAILABLE: {
    code: 'notification.inbox_store_unavailable',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Inbox store unavailable'
  },
  INBOX_INVALID_ITEM: {
    code: 'notification.inbox_invalid_item',
    status: HttpStatus.BAD_REQUEST,
    message: 'The inbox item is not valid'
  },
  PUSH_DEVICES_NOT_CONFIGURED: {
    code: 'notification.push_devices_not_configured',
    status: HttpStatus.CONFLICT,
    message: 'The push device registry is not configured'
  },
  PUSH_DEVICE_STORE_UNAVAILABLE: {
    code: 'notification.push_device_store_unavailable',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Push device store unavailable'
  },
  PUSH_INVALID_DEVICE: {
    code: 'notification.push_invalid_device',
    status: HttpStatus.BAD_REQUEST,
    message: 'The push device is not valid'
  },
  DELIVERY_LOG_NOT_CONFIGURED: {
    code: 'notification.delivery_log_not_configured',
    status: HttpStatus.CONFLICT,
    message: 'The delivery log is not configured or cannot be read'
  },
  TEST_SEND_NOT_CONFIGURED: {
    code: 'notification.test_send_not_configured',
    status: HttpStatus.CONFLICT,
    message: 'Test sends are not configured'
  },
  TEST_SEND_COOLDOWN_ACTIVE: {
    code: 'notification.test_send_cooldown_active',
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'A test send was made too recently'
  },
  TEST_SEND_TIMED_OUT: {
    code: 'notification.test_send_timed_out',
    status: HttpStatus.GATEWAY_TIMEOUT,
    message: 'A test send did not answer in time; the message may still be delivered'
  },
  STORE_UNAVAILABLE: {
    code: 'notification.store_unavailable',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'A store did not answer in time'
  },
  NOTIFICATION_AUDIT_FAILED: {
    code: 'notification.audit_failed',
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'The audit trail is unavailable, so the action was not performed'
  },
  LIMIT_EXCEEDED: {
    code: 'notification.limit_exceeded',
    status: HttpStatus.BAD_REQUEST,
    message: 'A limit is above its bound'
  },
  INVALID_QUERY: {
    code: 'notification.invalid_query',
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid parameter'
  },
  PREFERENCE_LOCKED: {
    code: 'notification.preference_locked',
    status: HttpStatus.CONFLICT,
    message: 'This notification cannot be switched off'
  },
  PREFERENCE_CONFLICT: {
    code: 'notification.preference_conflict',
    status: HttpStatus.CONFLICT,
    message: 'The preferences were changed by another write'
  },
  PREFERENCE_ROW_FULL: {
    code: 'notification.preference_row_full',
    status: HttpStatus.CONFLICT,
    message: 'The stored preferences hold too many events to take this change'
  },
  PREFERENCE_AUDIT_FAILED: {
    code: 'notification.preference_audit_failed',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'The preference change was stored, but its audit entry was not written'
  },
  PREFERENCE_STORED_NOT_READ: {
    code: 'notification.preference_stored_not_read',
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'The preference change was stored, but the preferences could not be read back'
  }
}

describe('NOTIFICATION_ERROR_DEFINITIONS', () => {
  // The whole catalog, entry by entry and with no extra key: a removed property, a changed
  // status or message, a renamed code and an added entry each fail it.
  it('should be exactly the published catalog', () => {
    expect(NOTIFICATION_ERROR_DEFINITIONS).toStrictEqual(EXPECTED_CATALOG)
  })
})

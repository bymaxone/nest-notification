/**
 * @fileoverview Public error-code catalog for the shared subpath.
 * @layer shared
 *
 * Zero-dependency map of every notification error code. The string values are
 * the single source of truth a frontend matches against; the server's
 * `NOTIFICATION_ERROR_DEFINITIONS` re-states the same codes (with HTTP status +
 * message) and a CI gate asserts the two stay byte-for-byte identical.
 */

/**
 * Stable error-code identifiers, keyed by their symbolic name.
 *
 * Values are namespaced under `notification.*` and never change once published —
 * consumers branch on them to localize messages. The 24 entries cover the email,
 * template, OTP, SMS, push, audit, channel-config and scoping failure surfaces.
 */
export const NOTIFICATION_ERROR_CODES = {
  EMAIL_PROVIDER_NOT_CONFIGURED: 'notification.email_provider_not_configured',
  EMAIL_SEND_FAILED: 'notification.email_send_failed',
  EMAIL_ATTACHMENTS_TOO_LARGE: 'notification.email_attachments_too_large',
  EMAIL_INVALID_RECIPIENT: 'notification.email_invalid_recipient',
  /** The email payload carries neither a `template` nor a `subject` + `html` body source. */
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
  /**
   * A `tenantId`, `recipient` or `purpose` that cannot scope an OTP reached a
   * scoping boundary: empty, whitespace-only, not a string at all, carrying a
   * control character, not well-formed UTF-16, or, for a purpose, longer than 64 characters or made of
   * anything but `A-Z a-z 0-9 : _ -`. Distinct from
   * {@link EMAIL_INVALID_RECIPIENT}, which is about a malformed address rather
   * than a value that cannot scope anything.
   */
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
  TEST_SEND_TIMED_OUT: 'notification.test_send_timed_out',
  STORE_UNAVAILABLE: 'notification.store_unavailable',
  NOTIFICATION_AUDIT_FAILED: 'notification.audit_failed'
} as const

/**
 * The literal-union type of every value in {@link NOTIFICATION_ERROR_CODES}.
 */
export type NotificationErrorCode =
  (typeof NOTIFICATION_ERROR_CODES)[keyof typeof NOTIFICATION_ERROR_CODES]

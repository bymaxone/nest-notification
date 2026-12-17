/**
 * @fileoverview Server-side error catalog: code + HTTP status + default message.
 * @layer domain
 *
 * Each definition pairs a stable error code with the HTTP status and English
 * message `NotificationException` emits. The code strings are byte-for-byte
 * identical to `shared/constants/error-codes.ts`; a CI gate asserts the two stay
 * in sync.
 */

import { HttpStatus } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'

/** Shape of one entry in {@link NOTIFICATION_ERROR_DEFINITIONS}. */
export interface NotificationErrorDefinition {
  code: string
  status: HttpStatus
  message: string
}

/**
 * The complete error catalog, keyed by symbolic name. Drives both the HTTP status
 * and the default message of every `NotificationException`.
 */
export const NOTIFICATION_ERROR_DEFINITIONS = {
  EMAIL_PROVIDER_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.EMAIL_PROVIDER_NOT_CONFIGURED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Email provider not configured'
  },
  EMAIL_SEND_FAILED: {
    code: NOTIFICATION_ERROR_CODES.EMAIL_SEND_FAILED,
    status: HttpStatus.BAD_GATEWAY,
    message: 'Failed to send email'
  },
  EMAIL_ATTACHMENTS_TOO_LARGE: {
    code: NOTIFICATION_ERROR_CODES.EMAIL_ATTACHMENTS_TOO_LARGE,
    status: HttpStatus.PAYLOAD_TOO_LARGE,
    message: 'Email attachments exceed size limit'
  },
  /** Raised for an OTP recipient that is not one mailbox, and for a message over `maxRecipients`. */
  EMAIL_INVALID_RECIPIENT: {
    code: NOTIFICATION_ERROR_CODES.EMAIL_INVALID_RECIPIENT,
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid recipient email'
  },
  EMAIL_MISSING_BODY: {
    code: NOTIFICATION_ERROR_CODES.EMAIL_MISSING_BODY,
    status: HttpStatus.BAD_REQUEST,
    message: 'Email payload requires either a template or a subject and html body'
  },
  TEMPLATE_NOT_FOUND: {
    code: NOTIFICATION_ERROR_CODES.TEMPLATE_NOT_FOUND,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Email template not found'
  },
  TEMPLATE_RENDER_FAILED: {
    code: NOTIFICATION_ERROR_CODES.TEMPLATE_RENDER_FAILED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Failed to render email template'
  },
  OTP_STORAGE_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.OTP_STORAGE_NOT_CONFIGURED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'OTP storage not configured'
  },
  OTP_EMAIL_DELIVERY_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.OTP_EMAIL_DELIVERY_NOT_CONFIGURED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'OTP email delivery requested but email channel not configured'
  },
  OTP_MANUAL_DELIVERY_UNAVAILABLE: {
    code: NOTIFICATION_ERROR_CODES.OTP_MANUAL_DELIVERY_UNAVAILABLE,
    status: HttpStatus.BAD_REQUEST,
    message: 'OTP manual delivery is unavailable while otp.codeSecret is set'
  },
  OTP_COOLDOWN_ACTIVE: {
    code: NOTIFICATION_ERROR_CODES.OTP_COOLDOWN_ACTIVE,
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'Resend cooldown is active'
  },
  /** Reserved: `verify()` returns `{ valid: false, reason: 'not_found' }` instead of throwing. */
  OTP_NOT_FOUND: {
    code: NOTIFICATION_ERROR_CODES.OTP_NOT_FOUND,
    status: HttpStatus.NOT_FOUND,
    message: 'OTP not found or expired'
  },
  /** Reserved: an expired code is reported as `not_found`. */
  OTP_EXPIRED: {
    code: NOTIFICATION_ERROR_CODES.OTP_EXPIRED,
    status: HttpStatus.GONE,
    message: 'OTP code expired'
  },
  /** Reserved: `verify()` returns `{ valid: false, reason: 'max_attempts' }` instead of throwing. */
  OTP_MAX_ATTEMPTS_EXCEEDED: {
    code: NOTIFICATION_ERROR_CODES.OTP_MAX_ATTEMPTS_EXCEEDED,
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'Maximum OTP attempts exceeded'
  },
  /** Raised when the OTP store cannot be reached, is closed, or timed out: the caller may retry. */
  OTP_STORAGE_UNAVAILABLE: {
    code: NOTIFICATION_ERROR_CODES.OTP_STORAGE_UNAVAILABLE,
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'OTP storage unavailable'
  },
  /**
   * Raised when the OTP store fails in a way that is not an outage: a method of it threw, rejected
   * or could not be read. The store's own error is the `cause`; its text is never in the message.
   */
  OTP_STORAGE_FAILED: {
    code: NOTIFICATION_ERROR_CODES.OTP_STORAGE_FAILED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'OTP storage failed'
  },
  /** Reserved: `verify()` returns `{ valid: false, reason: 'invalid_code' }` instead of throwing. */
  OTP_INVALID_CODE: {
    code: NOTIFICATION_ERROR_CODES.OTP_INVALID_CODE,
    status: HttpStatus.UNAUTHORIZED,
    message: 'Invalid OTP code'
  },
  OTP_INVALID_LENGTH: {
    code: NOTIFICATION_ERROR_CODES.OTP_INVALID_LENGTH,
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid OTP length config'
  },
  /** Reserved: the SMS channel is not implemented. */
  SMS_PROVIDER_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.SMS_PROVIDER_NOT_CONFIGURED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'SMS provider not configured'
  },
  /** Reserved: the SMS channel is not implemented. */
  SMS_SEND_FAILED: {
    code: NOTIFICATION_ERROR_CODES.SMS_SEND_FAILED,
    status: HttpStatus.BAD_GATEWAY,
    message: 'Failed to send SMS'
  },
  /** Reserved: the SMS channel is not implemented. */
  SMS_INVALID_RECIPIENT: {
    code: NOTIFICATION_ERROR_CODES.SMS_INVALID_RECIPIENT,
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid phone number'
  },
  /** The push provider reports itself not configured. */
  PUSH_PROVIDER_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.PUSH_PROVIDER_NOT_CONFIGURED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Push provider not configured'
  },
  /** Nothing was sent: the provider failed the call. The provider's own text is never carried. */
  PUSH_SEND_FAILED: {
    code: NOTIFICATION_ERROR_CODES.PUSH_SEND_FAILED,
    status: HttpStatus.BAD_GATEWAY,
    message: 'Failed to send push notification'
  },
  AUDIT_LOG_FAILED: {
    code: NOTIFICATION_ERROR_CODES.AUDIT_LOG_FAILED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Audit log write failed'
  },
  CHANNEL_DISABLED: {
    code: NOTIFICATION_ERROR_CODES.CHANNEL_DISABLED,
    status: HttpStatus.NOT_IMPLEMENTED,
    message: 'Channel not enabled in module config'
  },
  PREFERENCES_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCES_NOT_CONFIGURED,
    status: HttpStatus.CONFLICT,
    message: 'Notification preferences are not configured'
  },
  PREFERENCE_STORE_UNAVAILABLE: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCE_STORE_UNAVAILABLE,
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Preference store unavailable'
  },
  PREFERENCE_LOCKED: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCE_LOCKED,
    status: HttpStatus.CONFLICT,
    message: 'This notification cannot be switched off'
  },
  PREFERENCE_CONFLICT: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCE_CONFLICT,
    status: HttpStatus.CONFLICT,
    message: 'The preferences were changed by another write'
  },
  PREFERENCE_ROW_FULL: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCE_ROW_FULL,
    status: HttpStatus.CONFLICT,
    message: 'The stored preferences hold too many events to take this change'
  },
  PREFERENCE_AUDIT_FAILED: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCE_AUDIT_FAILED,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'The preference change was stored, but its audit entry was not written'
  },
  PREFERENCE_STORED_NOT_READ: {
    code: NOTIFICATION_ERROR_CODES.PREFERENCE_STORED_NOT_READ,
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'The preference change was stored, but the preferences could not be read back'
  },
  INBOX_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.INBOX_NOT_CONFIGURED,
    status: HttpStatus.CONFLICT,
    message: 'The notification inbox is not configured'
  },
  INBOX_STORE_UNAVAILABLE: {
    code: NOTIFICATION_ERROR_CODES.INBOX_STORE_UNAVAILABLE,
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Inbox store unavailable'
  },
  LIMIT_EXCEEDED: {
    code: NOTIFICATION_ERROR_CODES.LIMIT_EXCEEDED,
    status: HttpStatus.BAD_REQUEST,
    message: 'A limit is above its bound'
  },
  INBOX_INVALID_ITEM: {
    code: NOTIFICATION_ERROR_CODES.INBOX_INVALID_ITEM,
    status: HttpStatus.BAD_REQUEST,
    message: 'The inbox item is not valid'
  },
  PUSH_DEVICES_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.PUSH_DEVICES_NOT_CONFIGURED,
    status: HttpStatus.CONFLICT,
    message: 'The push device registry is not configured'
  },
  PUSH_DEVICE_STORE_UNAVAILABLE: {
    code: NOTIFICATION_ERROR_CODES.PUSH_DEVICE_STORE_UNAVAILABLE,
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'Push device store unavailable'
  },
  DELIVERY_LOG_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.DELIVERY_LOG_NOT_CONFIGURED,
    status: HttpStatus.CONFLICT,
    message: 'The delivery log is not configured or cannot be read'
  },
  TEST_SEND_NOT_CONFIGURED: {
    code: NOTIFICATION_ERROR_CODES.TEST_SEND_NOT_CONFIGURED,
    status: HttpStatus.CONFLICT,
    message: 'Test sends are not configured'
  },
  TEST_SEND_COOLDOWN_ACTIVE: {
    code: NOTIFICATION_ERROR_CODES.TEST_SEND_COOLDOWN_ACTIVE,
    status: HttpStatus.TOO_MANY_REQUESTS,
    message: 'A test send was made too recently'
  },
  TEST_SEND_TIMED_OUT: {
    code: NOTIFICATION_ERROR_CODES.TEST_SEND_TIMED_OUT,
    status: HttpStatus.GATEWAY_TIMEOUT,
    message: 'A test send did not answer in time; the message may still be delivered'
  },
  STORE_UNAVAILABLE: {
    code: NOTIFICATION_ERROR_CODES.STORE_UNAVAILABLE,
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'A store did not answer in time'
  },
  PUSH_INVALID_DEVICE: {
    code: NOTIFICATION_ERROR_CODES.PUSH_INVALID_DEVICE,
    status: HttpStatus.BAD_REQUEST,
    message: 'The push device is not valid'
  },
  NOTIFICATION_AUDIT_FAILED: {
    code: NOTIFICATION_ERROR_CODES.NOTIFICATION_AUDIT_FAILED,
    status: HttpStatus.SERVICE_UNAVAILABLE,
    message: 'The audit trail is unavailable, so the action was not performed'
  },
  INVALID_QUERY: {
    code: NOTIFICATION_ERROR_CODES.INVALID_QUERY,
    status: HttpStatus.BAD_REQUEST,
    message: 'Invalid parameter'
  },
  INVALID_SCOPE_IDENTIFIER: {
    code: NOTIFICATION_ERROR_CODES.INVALID_SCOPE_IDENTIFIER,
    status: HttpStatus.BAD_REQUEST,
    message: 'A tenant, recipient or purpose identifier is not valid'
  }
} as const satisfies Record<string, NotificationErrorDefinition>

/** The symbolic key of any entry in {@link NOTIFICATION_ERROR_DEFINITIONS}. */
export type NotificationErrorKey = keyof typeof NOTIFICATION_ERROR_DEFINITIONS

/**
 * Indexed view of the catalog keyed by symbolic name. Using a `Map` for lookups
 * avoids object-injection on a caller-supplied key (CodeQL js/prototype-pollution
 * and the `security/detect-object-injection` lint).
 */
export const NOTIFICATION_ERROR_DEFINITION_MAP: ReadonlyMap<
  NotificationErrorKey,
  NotificationErrorDefinition
> = new Map(
  Object.entries(NOTIFICATION_ERROR_DEFINITIONS) as Array<
    [NotificationErrorKey, NotificationErrorDefinition]
  >
)

export { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'

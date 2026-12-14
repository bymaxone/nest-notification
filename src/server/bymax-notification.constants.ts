/**
 * @fileoverview Dependency-injection tokens for the notification module.
 * @layer infrastructure
 *
 * Tokens are `Symbol`s, not strings, so they can never collide with another
 * library's provider tokens. They are exported publicly so a consumer can pull a
 * provider out of the container (e.g. `app.get(BYMAX_NOTIFICATION_EMAIL_PROVIDER)`)
 * to override or assert it in tests.
 */

/** Token for the resolved, frozen `ResolvedNotificationOptions`. */
export const BYMAX_NOTIFICATION_OPTIONS = Symbol('BYMAX_NOTIFICATION_OPTIONS')

/** Token for the registered `IEmailProvider`. */
export const BYMAX_NOTIFICATION_EMAIL_PROVIDER = Symbol('BYMAX_NOTIFICATION_EMAIL_PROVIDER')

/** Token for the registered `IOtpStorage`. */
export const BYMAX_NOTIFICATION_OTP_STORAGE = Symbol('BYMAX_NOTIFICATION_OTP_STORAGE')

/** Token for the registered `ISmsProvider` — reserved; no SMS service is wired. */
export const BYMAX_NOTIFICATION_SMS_PROVIDER = Symbol('BYMAX_NOTIFICATION_SMS_PROVIDER')

/** Token for the registered `IPushProvider`. */
export const BYMAX_NOTIFICATION_PUSH_PROVIDER = Symbol('BYMAX_NOTIFICATION_PUSH_PROVIDER')

/** Token for the registered `IEmailTemplateRenderer`. */
export const BYMAX_NOTIFICATION_TEMPLATE_RENDERER = Symbol('BYMAX_NOTIFICATION_TEMPLATE_RENDERER')

/** Token for the registered `INotificationLogRepository`. */
export const BYMAX_NOTIFICATION_LOG_REPOSITORY = Symbol('BYMAX_NOTIFICATION_LOG_REPOSITORY')

/**
 * Token of the optional `INotificationObserver`. When something provides it, the services report
 * every send and every OTP event to it and run their operations inside its spans; when nothing
 * does, they do none of that and cost nothing. `NotificationObservabilityModule` provides it.
 */
export const BYMAX_NOTIFICATION_OBSERVER = Symbol('BYMAX_NOTIFICATION_OBSERVER')

/**
 * Internal token of the repository every audit writer uses: the one the host configured, wrapped so
 * that the entries it receives are escaped. The public {@link BYMAX_NOTIFICATION_LOG_REPOSITORY}
 * still resolves to the host's own instance. Not part of the package's public API.
 */
export const BYMAX_NOTIFICATION_AUDIT_SINK = Symbol('BYMAX_NOTIFICATION_AUDIT_SINK')

/** Token for the registered `INotificationPreferenceStore`. */
export const BYMAX_NOTIFICATION_PREFERENCE_STORE = Symbol('BYMAX_NOTIFICATION_PREFERENCE_STORE')

/** Token for the registered `IPushDeviceStore`. */
export const BYMAX_NOTIFICATION_PUSH_DEVICE_STORE = Symbol('BYMAX_NOTIFICATION_PUSH_DEVICE_STORE')

/** Token for the registered `IInboxStore`. */
export const BYMAX_NOTIFICATION_INBOX_STORE = Symbol('BYMAX_NOTIFICATION_INBOX_STORE')

/** Token for the registered `IInboxAnnouncer`. */
export const BYMAX_NOTIFICATION_INBOX_ANNOUNCER = Symbol('BYMAX_NOTIFICATION_INBOX_ANNOUNCER')

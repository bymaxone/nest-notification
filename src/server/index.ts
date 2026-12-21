/**
 * @fileoverview Public entry point for the server subpath (`@bymax-one/nest-notification`).
 * @layer api
 *
 * Exposes the dynamic module, DI tokens, public interface types, reference
 * providers, the error catalog + exception, and the canonical purpose constants.
 * Internal implementation (config resolution internals, crypto utils) stays
 * internal until a later surface needs it.
 */

// Dynamic module
export { BymaxNotificationModule } from './bymax-notification.module'

// Services
export {
  EmailService,
  type EmailAuditMark,
  type EmailDeliveryResult,
  type EmailSendInput,
  type EmailSendPlatformTemplateInput,
  type EmailSendTemplateInput
} from './services/email.service'
export {
  PushService,
  type PushCredentialObservation,
  type PushSendInput
} from './services/push.service'
export {
  OtpService,
  type OtpGenerateInput,
  type OtpVerifyInput,
  type OtpConsumeInput,
  type OtpStatusInput,
  type OtpGenerateResult,
  type OtpStatusResult
} from './services/otp.service'
export {
  NotificationService,
  type DispatchInput,
  type DispatchResult,
  type EmailDispatchPayload,
  type OtpDispatchPayload
} from './services/notification.service'

// Push device registry
export { PushDeviceService } from './push/push-device.service'
export { InMemoryPushDeviceStore } from './push/in-memory-push-device.store'
export { RedisPushDeviceStore } from './push/redis-push-device.store'
export type {
  RedisPushDeviceLike,
  RedisPushDeviceStoreOptions
} from './push/redis-push-device.store'
export type {
  IPushDeviceStore,
  PushDevice,
  PushDeviceUpsert
} from './interfaces/push-device-store.interface'
export type {
  PushDeviceConfig,
  PushDeviceCount,
  PushDeviceRegisterInput,
  PushDeviceRegisterResult,
  PushDeviceScope,
  PushSendToUserInput,
  PushSendToUserResult,
  PushDevicesOptions,
  PushDeviceTenantScope,
  PushDeviceUnregisterInput,
  PushDeviceUnregisterResult
} from './interfaces/push-device.interface'
export type { PushDeviceView, PushPlatform } from '../shared/types/push.types'

// In-app inbox
export { InboxService } from './inbox/inbox.service'
export { InMemoryInboxStore } from './inbox/in-memory-inbox.store'
export { RedisInboxStore } from './inbox/redis-inbox.store'
export type { RedisInboxLike, RedisInboxStoreOptions } from './inbox/redis-inbox.store'
export type {
  IInboxStore,
  InboxItem,
  InboxStoreListParams
} from './interfaces/inbox-store.interface'
export type {
  InboxConfig,
  InboxListInput,
  InboxMarkReadInput,
  InboxMarkResult,
  InboxOptions,
  InboxPage,
  InboxPublishInput,
  InboxPublishResult,
  InboxScope,
  InboxUnreadCount
} from './interfaces/inbox.interface'
export type { IInboxAnnouncer, InboxAnnouncement } from './interfaces/inbox-announcer.interface'
export type { InboxItemView, InboxTarget } from '../shared/types/inbox.types'

// Notification preferences
export { NotificationPreferencesService } from './preferences/notification-preferences.service'
export { InMemoryNotificationPreferenceStore } from './preferences/in-memory-preference.store'
export {
  RedisNotificationPreferenceStore,
  type RedisNotificationPreferenceStoreOptions,
  type RedisPreferenceLike
} from './preferences/redis-preference.store'
export type {
  INotificationPreferenceStore,
  PreferencesWrite,
  StoredPreferences
} from './interfaces/notification-preference-store.interface'
export type {
  NotificationEventDefinition,
  NotificationPreferenceRef,
  PreferenceCatalogue,
  PreferenceChange,
  PreferenceCheckInput,
  PreferenceResolveInput,
  PreferenceScope,
  PreferenceState,
  PreferencesOptions,
  PreferencesView,
  PreferenceUpdateInput
} from './interfaces/notification-preferences.interface'
export type { PreferenceChannel } from '../shared/types/preference-channel.types'

// Interceptors
export { NotificationAuditInterceptor } from './interceptors/notification-audit.interceptor'

// Injection tokens
export {
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_EMAIL_PROVIDER,
  BYMAX_NOTIFICATION_OTP_STORAGE,
  BYMAX_NOTIFICATION_SMS_PROVIDER,
  BYMAX_NOTIFICATION_PUSH_PROVIDER,
  BYMAX_NOTIFICATION_PREFERENCE_STORE,
  BYMAX_NOTIFICATION_PUSH_DEVICE_STORE,
  BYMAX_NOTIFICATION_INBOX_STORE,
  BYMAX_NOTIFICATION_INBOX_ANNOUNCER,
  BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
  BYMAX_NOTIFICATION_LOG_REPOSITORY,
  BYMAX_NOTIFICATION_OBSERVER
} from './bymax-notification.constants'

// Canonical constants
export {
  NOTIFICATION_PURPOSES,
  type CanonicalNotificationPurpose
} from './constants/notification-purposes'
export {
  CANONICAL_EMAIL_TEMPLATES,
  type CanonicalEmailTemplate
} from './constants/canonical-templates'

// Observation contract (types)
export type {
  INotificationObserver,
  NotificationObservedChannel,
  NotificationOtpEvent,
  NotificationOtpEventName,
  NotificationPushFailureEvent,
  NotificationSendEvent,
  NotificationSendOutcome,
  NotificationSpanAttributes,
  NotificationSpanName
} from './interfaces/notification-observer.interface'

// Interface contracts (types)
export type {
  IEmailProvider,
  EmailSendOptions,
  EmailSendResult,
  EmailAttachment,
  IOtpStorage,
  OtpEntry,
  OtpVerifyResult,
  ConsumeAttemptResult,
  IEmailTemplateRenderer,
  RenderedEmail,
  TemplateDescriptor,
  TemplateMeta,
  TemplateVariable,
  INotificationLogRepository,
  INotificationLogReader,
  NotificationLogClass,
  NotificationLogQuery,
  NotificationLogPage,
  NotificationLogEntry,
  NotificationLogChannel,
  NotificationLogVerb,
  NotificationLogOutcome,
  NotificationLogActor,
  ISmsProvider,
  SmsSendOptions,
  SmsSendResult,
  IPushProvider,
  PushSendOptions,
  PushSendResult,
  BymaxNotificationModuleOptions,
  BymaxNotificationModuleAsyncOptions,
  BymaxNotificationModuleOptionsFactory,
  GlobalOptions,
  NotificationRequest,
  EmailChannelOptions,
  OtpChannelOptions,
  OtpPurposeConfig,
  SmsChannelOptions,
  PushChannelOptions,
  AuditOptions
} from './interfaces'

// Resolved-options types (advanced consumers)
export type {
  ResolvedNotificationOptions,
  ResolvedGlobalOptions,
  ResolvedEmailOptions,
  ResolvedOtpOptions,
  ResolvedPushOptions,
  ResolvedAuditOptions
} from './config/resolved-options'

// Reference providers
export { NoOpEmailProvider } from './providers/no-op-email.provider'
export { NoOpNotificationLogRepository } from './providers/no-op-notification-log.repository'

// Capability contribution (collected by a host running `BymaxCoreModule`)
export {
  BYMAX_NOTIFICATION_CAPABILITIES,
  NotificationCapabilitiesContributor,
  type NotificationCapabilityContribution,
  type NotificationCapabilityContributor,
  type NotificationCapabilityEntry
} from './bymax-notification.capabilities'
export {
  InMemoryNotificationLogRepository,
  type InMemoryNotificationLogOptions
} from './providers/in-memory-notification-log.repository'
export {
  RedisNotificationLogRepository,
  type RedisNotificationLogOptions,
  type RedisNotificationLogLike
} from './providers/redis-notification-log.repository'
export { NOTIFICATION_LOG_VERB_CLASS, classOfEntry } from './utils/notification-log-class'
export { MAX_LOG_PAGE_SIZE } from './utils/notification-log-query'
export {
  DefaultTemplateRenderer,
  type DefaultTemplateRendererOptions,
  type TemplateDefinition,
  type MissingVariableMode
} from './providers/default-template-renderer'
export {
  ResendEmailProvider,
  type ResendEmailProviderOptions
} from './providers/resend-email.provider'
export {
  SmtpEmailProvider,
  type SmtpEmailProviderOptions,
  type SmtpCredentials,
  type SmtpPoolOptions,
  type SmtpTlsKeyEntry,
  type SmtpTlsOptions,
  type SmtpTlsPfxEntry
} from './providers/smtp-email.provider'
export { InMemoryOtpStorage, type InMemoryStorageSize } from './providers/in-memory-otp.storage'
export {
  RedisOtpStorage,
  type RedisOtpStorageOptions,
  type RedisLike
} from './providers/redis-otp.storage'

// Utilities — for advanced consumers writing custom storages/providers
export { hashTenantRecipient } from './utils/hash'
export { generateOtpCode } from './utils/code-generator'
export { safeCompare } from './utils/timing-safe-compare'

// Cooldown presentation helpers — for consumers building Retry-After headers / countdowns
export { toRetryAfterHeader, cooldownExpiresAt, formatCooldown } from './utils/cooldown-helpers'

// Errors and exception
export {
  NotificationException,
  NOTIFICATION_ERROR_DEFINITIONS,
  NOTIFICATION_ERROR_CODES,
  type NotificationExceptionOptions,
  type NotificationErrorKey,
  type NotificationErrorDefinition
} from './errors'

// Convenience re-exports from the shared subpath
export type {
  OtpPurpose,
  NotificationChannel,
  NotificationErrorResponse,
  NotificationErrorCode
} from '../shared'
export { DEFAULT_TTLS } from '../shared'

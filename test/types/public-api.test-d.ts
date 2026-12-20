/**
 * @fileoverview Compile-time type tests for the public API of `@bymax-one/nest-notification`.
 * @layer test
 *
 * The published contracts are part of the product: a consumer writing an
 * `IOtpStorage` or narrowing an `OtpVerifyResult` depends on these shapes being
 * exactly what the documentation promises. These assertions lock the discriminated
 * unions, the storage primitives that must stay atomic, and the hook state objects,
 * so a refactor that silently widens or loosens a signature fails `pnpm test:types`
 * (`tsc`). There is no runtime here — everything is checked by the compiler.
 */
import type { DynamicModule } from '@nestjs/common'
import type { PeerCertificate } from 'node:tls'
import type { Redis } from 'ioredis'

import type {
  EmailDeliveryResult,
  EmailSendPlatformTemplateInput,
  EmailSendTemplateInput,
  IOtpStorage,
  IEmailProvider,
  IEmailTemplateRenderer,
  INotificationLogRepository,
  OtpVerifyResult,
  ConsumeAttemptResult,
  OtpGenerateResult,
  OtpService,
  EmailService,
  NotificationLogEntry,
  BymaxNotificationModuleOptions,
  SmtpEmailProviderOptions,
  RedisLike,
  IPushProvider,
  PushSendResult,
  PushService,
  IInboxStore,
  InboxService,
  IInboxAnnouncer,
  InboxAnnouncement,
  InboxOptions,
  InboxMarkResult,
  InboxPublishResult,
  IPushDeviceStore,
  PushDeviceService,
  PushDevicesOptions,
  INotificationLogReader,
  NotificationLogClass,
  NotificationLogPage,
  NotificationLogQuery,
  NotificationLogVerb
} from '@bymax-one/nest-notification'
import {
  BymaxNotificationModule,
  SmtpEmailProvider,
  hashTenantRecipient,
  safeCompare,
  toRetryAfterHeader,
  InMemoryInboxStore,
  RedisInboxStore,
  InMemoryPushDeviceStore,
  RedisPushDeviceStore,
  InMemoryNotificationLogRepository,
  RedisNotificationLogRepository,
  NOTIFICATION_LOG_VERB_CLASS
} from '@bymax-one/nest-notification'
import type {
  NotificationErrorCode,
  OtpPurpose,
  PushFailureReason,
  PushTokenResult
} from '@bymax-one/nest-notification/shared'
import { INBOX_EVENT_NAMES, NOTIFICATION_ERROR_CODES } from '@bymax-one/nest-notification/shared'
import type { InboxItemView, PushDeviceView } from '@bymax-one/nest-notification/shared'
import type { UseOtpInputState, UseOtpCountdownState } from '@bymax-one/nest-notification/react'
import type { IHealthIndicator } from '@bymax-one/nest-core/health'
import type { INotificationObserver } from '@bymax-one/nest-notification'
import {
  NotificationHealthIndicator,
  NotificationMetrics,
  NotificationObservabilityModule,
  NotificationTracing
} from '@bymax-one/nest-notification/observability'
import { BymaxNotificationAdminModule } from '@bymax-one/nest-notification/admin'
import type {
  AdminDeliverySource,
  AdminSendTestResult,
  DeliveryPage,
  DeliveryRecord,
  NotificationAdminConfig,
  NotificationAdminService,
  TemplatePreview
} from '@bymax-one/nest-notification/admin'
import { ExpoPushProvider } from '@bymax-one/nest-notification/push'
import type { ExpoPushProviderOptions } from '@bymax-one/nest-notification/push'
import { ApnsPushProvider } from '@bymax-one/nest-notification/push/apns'
import type { ApnsConnect, ApnsPushProviderOptions } from '@bymax-one/nest-notification/push/apns'
import { FcmPushProvider } from '@bymax-one/nest-notification/push/fcm'
import type { FcmFetch, FcmPushProviderOptions } from '@bymax-one/nest-notification/push/fcm'
import type { OtpStorageContractCase } from '@bymax-one/nest-notification/testing'
import { otpStorageContract } from '@bymax-one/nest-notification/testing'

/** Exact (invariant) type equality — stricter than mutual assignability. */
type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false
/** Compiles only when the assertion holds; a false assertion is a type error. */
type Expect<T extends true> = T

// ---------------------------------------------------------------------------
// Module surface
// ---------------------------------------------------------------------------

// Both registration entry points resolve to a NestJS `DynamicModule` — consumers
// spread the result straight into an `imports` array.
type _ForRoot = Expect<Equal<ReturnType<typeof BymaxNotificationModule.forRoot>, DynamicModule>>
type _ForRootAsync = Expect<
  Equal<ReturnType<typeof BymaxNotificationModule.forRootAsync>, DynamicModule>
>
// `forRoot` takes the public options object, not a resolved/internal shape.
type _ForRootArg = Expect<
  Equal<Parameters<typeof BymaxNotificationModule.forRoot>[0], BymaxNotificationModuleOptions>
>

// ---------------------------------------------------------------------------
// OTP verification — the discriminated unions consumers switch on
// ---------------------------------------------------------------------------

declare const _otp: OtpService

// `verify` never resolves a bare boolean: the failure reason is part of the contract
// so a consumer can distinguish "wrong code" (with attempts left) from "locked out".
type _Verify = Expect<Equal<ReturnType<typeof _otp.verify>, Promise<OtpVerifyResult>>>
// `generate` never returns the plaintext code — only when it expires and when the
// caller may ask again.
type _Generate = Expect<Equal<ReturnType<typeof _otp.generate>, Promise<OtpGenerateResult>>>
type _GenerateShape = Expect<
  Equal<
    OtpGenerateResult,
    { expiresAt: number; cooldownSeconds: number; resendAvailableAt: number }
  >
>
// `consume` is fire-and-forget: it resolves `void` and throws on failure.
type _Consume = Expect<Equal<ReturnType<typeof _otp.consume>, Promise<void>>>

// Narrowing on `valid` must expose `remainingAttempts` only in the invalid-code
// branch — that is the only outcome where a countdown is meaningful.
declare const result: OtpVerifyResult
if (!result.valid && result.reason === 'invalid_code') {
  type _Remaining = Expect<Equal<typeof result.remainingAttempts, number>>
}
// The success branch carries nothing else: no code, no metadata.
type _ValidBranch = Expect<Equal<Extract<OtpVerifyResult, { valid: true }>, { valid: true }>>

// The storage-level primitive keeps its own union — `ok` is the only branch that
// hands back an entry, so a custom storage cannot forget to return one.
type _ConsumeOk = Expect<
  Equal<Extract<ConsumeAttemptResult, { status: 'ok' }>['entry']['code'], string>
>
type _ConsumeStatuses = Expect<
  Equal<ConsumeAttemptResult['status'], 'not_found' | 'max_attempts' | 'ok'>
>

// ---------------------------------------------------------------------------
// Storage contract — the atomic primitives a custom implementation must provide
// ---------------------------------------------------------------------------

// `consumeAttempt` is the only way to spend an attempt; it must stay async and
// keyed by the (tenant, recipient, purpose) triple.
type _ConsumeAttempt = Expect<
  Equal<
    Parameters<IOtpStorage['consumeAttempt']>,
    [tenantId: string, recipient: string, purpose: string]
  >
>
type _ConsumeAttemptRet = Expect<
  Equal<ReturnType<IOtpStorage['consumeAttempt']>, Promise<ConsumeAttemptResult>>
>
// `tryAcquireCooldown` resolves the acquire/reject decision — never `void`, or the
// caller could not tell that a cooldown is already running.
type _Cooldown = Expect<Equal<ReturnType<IOtpStorage['tryAcquireCooldown']>, Promise<boolean>>>
// A read-only `get` is nullable: absent and expired are indistinguishable.
type _StorageGet = Expect<
  Equal<Awaited<ReturnType<IOtpStorage['get']>>, Awaited<ReturnType<IOtpStorage['get']>> | null>
>

// ---------------------------------------------------------------------------
// Provider contracts — implemented by the consumer, so every member is checked
// ---------------------------------------------------------------------------

declare const _emailProvider: IEmailProvider
declare const _renderer: IEmailTemplateRenderer
declare const _logRepository: INotificationLogRepository
declare const _email: EmailService

// The adapter surface is closed: adding a member here is a breaking change for
// every consumer-written provider, so the member set is asserted exactly. Each
// carries a `name` because it is what the audit trail and startup logs identify.
type _ProviderKeys = Expect<Equal<keyof typeof _emailProvider, 'send' | 'isConfigured' | 'name'>>
type _RendererKeys = Expect<
  Equal<keyof typeof _renderer, 'render' | 'hasTemplate' | 'name' | 'listTemplates'>
>
type _LogKeys = Expect<Equal<keyof typeof _logRepository, 'create' | 'name'>>
// The startup readiness check is synchronous — it runs during module init, before
// anything can be awaited on the request path.
type _IsConfigured = Expect<Equal<ReturnType<typeof _emailProvider.isConfigured>, boolean>>

// The bundled SMTP adapter satisfies the same closed contract a consumer implements.
const _smtpIsAProvider: IEmailProvider = new SmtpEmailProvider({ host: 'localhost', port: 1025 })
// The usual form of the identity check, written with the certificate type Node hands it, compiles as
// supplied: a consumer never needs a cast to wire a custom verifier.
const _smtpAcceptsTypedIdentityCheck: SmtpEmailProviderOptions = {
  host: 'localhost',
  tls: {
    minVersion: 'TLSv1.3',
    checkServerIdentity: (_host: string, cert: PeerCertificate): Error | undefined =>
      cert.subject.CN === 'relay' ? undefined : new Error('wrong certificate')
  }
}
// Credentials read straight from `process.env` are `string | undefined`. They must
// type-check as supplied — `isConfigured()` is what reports a variable that failed to
// load, so a consumer never needs a non-null assertion to wire the provider up.
declare const envValue: string | undefined
const _smtpAcceptsEnvCredentials: SmtpEmailProviderOptions = {
  host: envValue,
  credentials: { user: envValue, pass: envValue }
}
// The audit sink receives entries, never raw OTP material.
type _LogCreate = Expect<Equal<Parameters<typeof _logRepository.create>[0], NotificationLogEntry>>
type _LogEntryHasNoCode = Expect<
  Equal<'code' extends keyof NotificationLogEntry ? true : false, false>
>
// `EmailService.send` resolves the provider's `messageId`, or `isSkipped` for a send the caller's
// own `preference` refused: delivery failures surface as a thrown `NotificationException`, never as
// a status field the caller might forget to read.
type _EmailSend = Expect<Equal<ReturnType<typeof _email.send>, Promise<EmailDeliveryResult>>>
type _EmailSendTemplate = Expect<
  Equal<ReturnType<typeof _email.sendTemplate>, Promise<EmailDeliveryResult>>
>
type _EmailSendPlatformTemplate = Expect<
  Equal<ReturnType<typeof _email.sendPlatformTemplate>, Promise<EmailDeliveryResult>>
>
// The platform's input is the template input without the tenant and the preference.
type _PlatformTemplateInput = Expect<
  Equal<EmailSendPlatformTemplateInput, Omit<EmailSendTemplateInput, 'tenantId' | 'preference'>>
>
type _LogEntryTenant = Expect<Equal<NotificationLogEntry['tenantId'], string | null>>
type _EmailDeliveryResult = Expect<
  Equal<EmailDeliveryResult, { messageId: string; isSkipped?: true }>
>

// ---------------------------------------------------------------------------
// Utilities re-exported for consumers writing their own adapters
// ---------------------------------------------------------------------------

type _Hash = Expect<
  Equal<typeof hashTenantRecipient, (tenantId: string, recipient: string) => string>
>
type _SafeCompare = Expect<Equal<typeof safeCompare, (expected: string, actual: string) => boolean>>
// `Retry-After` is a header value, so it must be a string even though the input is
// a number of seconds.
type _RetryAfter = Expect<Equal<typeof toRetryAfterHeader, (remainingSeconds: number) => string>>

// ---------------------------------------------------------------------------
// Shared subpath — must stay usable from a browser bundle with zero deps
// ---------------------------------------------------------------------------

// Error codes are a closed set derived from the catalog, not a widened `string`.
type _ErrorCode = Expect<
  Equal<
    NotificationErrorCode,
    (typeof NOTIFICATION_ERROR_CODES)[keyof typeof NOTIFICATION_ERROR_CODES]
  >
>
type _ErrorCodeNotString = Expect<Equal<string extends NotificationErrorCode ? true : false, false>>
// `OtpPurpose` stays open so consumers can define their own purposes alongside the
// canonical ones.
type _OtpPurpose = Expect<Equal<string extends OtpPurpose ? true : false, true>>

// ---------------------------------------------------------------------------
// React subpath — state/UX only, no transport
// ---------------------------------------------------------------------------

declare const _inputState: UseOtpInputState
declare const _countdownState: UseOtpCountdownState

// The hooks expose handlers and state, never a verify/submit call — talking to the
// backend is the consumer app's job.
type _NoVerify = Expect<Equal<'verify' extends keyof UseOtpInputState ? true : false, false>>
type _Values = Expect<Equal<typeof _inputState.values, string[]>>
type _Reset = Expect<Equal<typeof _inputState.reset, () => void>>
type _Remaining = Expect<Equal<typeof _countdownState.remainingSeconds, number>>

// ---------------------------------------------------------------------------
// Testing subpath — an executable contract for consumer-supplied storages
// ---------------------------------------------------------------------------

declare const consumerStorage: IOtpStorage

// The factory may be sync or async, and the result is a plain array the
// consumer feeds to whatever runner they use — no test framework in the type.
const _contractCases = otpStorageContract(() => consumerStorage)
const _asyncContractCases = otpStorageContract(async () => consumerStorage)

type _ContractCases = Expect<Equal<typeof _contractCases, OtpStorageContractCase[]>>
type _AsyncContractCases = Expect<Equal<typeof _asyncContractCases, OtpStorageContractCase[]>>
type _CaseRun = Expect<Equal<OtpStorageContractCase['run'], () => Promise<void>>>
type _CaseName = Expect<Equal<OtpStorageContractCase['name'], string>>

// ---------------------------------------------------------------------------
// RedisLike — the production example hands an ioredis client straight to the storage
// ---------------------------------------------------------------------------

declare const ioredisClient: Redis

// Passing the client as the documentation does must compile; the narrowed `set` forms are what
// make an ioredis overload set satisfy the interface.
const _redisClient: RedisLike = ioredisClient

// The observability subpath: the readiness check is a core health indicator, the metrics and the
// tracing are each an observer the services accept, and registering returns a dynamic module.
const _indicatorIsAHealthIndicator: IHealthIndicator = new NotificationHealthIndicator()
const _metricsIsAnObserver: INotificationObserver = new NotificationMetrics()
const _tracingIsAnObserver: INotificationObserver = new NotificationTracing()
type _RegisterReturns = Expect<
  Equal<ReturnType<typeof NotificationObservabilityModule.register>, DynamicModule>
>

// ---------------------------------------------------------------------------
// Push channel — the per-token contract a host acts on
// ---------------------------------------------------------------------------

declare const _pushProvider: IPushProvider
declare const _push: PushService

// The provider surface is closed, and `fetchReceipts` is the only optional member.
type _PushProviderKeys = Expect<
  Equal<keyof typeof _pushProvider, 'name' | 'isConfigured' | 'send' | 'fetchReceipts'>
>
// The reason a token was not served is a closed set: a host's `switch` over it is exhaustive.
type _PushReasons = Expect<
  Equal<
    PushFailureReason,
    | 'token_unregistered'
    | 'token_invalid'
    | 'message_too_big'
    | 'rate_limited'
    | 'provider_unavailable'
    | 'credentials'
    | 'unknown'
  >
>
// One result per token carries a closed reason, never provider text.
type _PushResultReason = Expect<Equal<PushTokenResult['reason'], PushFailureReason | undefined>>
type _PushSendResolves = Expect<Equal<Awaited<ReturnType<typeof _push.send>>, PushSendResult>>

// The FCM subpath: an `IPushProvider` whose options are the six documented keys.
declare const fcmOptions: FcmPushProviderOptions
const _fcmIsAPushProvider: IPushProvider = new FcmPushProvider(fcmOptions)
type _FcmOptionKeys = Expect<
  Equal<
    keyof FcmPushProviderOptions,
    'projectId' | 'clientEmail' | 'privateKey' | 'timeoutMs' | 'concurrency' | 'fetch'
  >
>
type _FcmFetchShape = Expect<Equal<FcmFetch, (url: string, init: RequestInit) => Promise<Response>>>

// The APNs subpath: an `IPushProvider` whose options are the eight documented keys.
declare const apnsOptions: ApnsPushProviderOptions
const _apnsIsAPushProvider: IPushProvider = new ApnsPushProvider(apnsOptions)
type _ApnsOptionKeys = Expect<
  Equal<
    keyof ApnsPushProviderOptions,
    | 'teamId'
    | 'keyId'
    | 'privateKey'
    | 'topic'
    | 'environment'
    | 'timeoutMs'
    | 'concurrency'
    | 'connect'
  >
>
type _ApnsConnectShape = Expect<
  Equal<ApnsConnect, (authority: string) => import('node:http2').ClientHttp2Session>
>

// The push subpath: the Expo adapter is an `IPushProvider`, and its options are the three documented keys.
const _expoIsAPushProvider: IPushProvider = new ExpoPushProvider()
type _ExpoOptionKeys = Expect<
  Equal<keyof ExpoPushProviderOptions, 'accessToken' | 'timeoutMs' | 'fetch'>
>

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

// Both bundled stores are the port a consumer implements.
type _MemoryInbox = Expect<InMemoryInboxStore extends IInboxStore ? true : false>
type _RedisInbox = Expect<RedisInboxStore extends IInboxStore ? true : false>

// A page carries the shared view of an item, which names neither tenant nor user.
type _InboxItems = Expect<
  Equal<Awaited<ReturnType<InboxService['list']>>['items'], InboxItemView[]>
>
type _InboxView = Expect<'tenantId' extends keyof InboxItemView ? false : true>

type _InboxPublished = Expect<
  Equal<Awaited<ReturnType<InboxService['publish']>>, InboxPublishResult>
>
type _InboxMarked = Expect<Equal<Awaited<ReturnType<InboxService['markRead']>>, InboxMarkResult>>
type _InboxAllMarked = Expect<
  Equal<Awaited<ReturnType<InboxService['markAllRead']>>, InboxMarkResult>
>
// An announcer is a class or an instance, and may answer nothing or a promise.
type _InboxAnnouncerOption = Expect<
  IInboxAnnouncer extends NonNullable<InboxOptions['announcer']> ? true : false
>
type _InboxAnnounce = Expect<
  Equal<Parameters<IInboxAnnouncer['announce']>, [event: InboxAnnouncement]>
>
const _inboxCreatedEvent: 'notification.created' = INBOX_EVENT_NAMES.created

// ---------------------------------------------------------------------------
// Audit log reader
// ---------------------------------------------------------------------------

// The bundled repository is the reader a consumer implements, and its pages are the public shape.
type _MemoryLog = Expect<
  InMemoryNotificationLogRepository extends INotificationLogReader ? true : false
>
type _RedisLog = Expect<
  RedisNotificationLogRepository extends INotificationLogReader & INotificationLogRepository
    ? true
    : false
>
type _LogPage = Expect<
  Equal<Awaited<ReturnType<INotificationLogReader['query']>>, NotificationLogPage>
>
type _LogQuery = Expect<Equal<Parameters<INotificationLogReader['query']>, [NotificationLogQuery]>>

// Every verb has a class: the table is keyed by exactly the verbs, so a new verb that nobody
// classified fails the type check here and in the table's own file.
type _VerbsClassified = Expect<Equal<keyof typeof NOTIFICATION_LOG_VERB_CLASS, NotificationLogVerb>>
type _ClassOfVerb = Expect<
  Equal<(typeof NOTIFICATION_LOG_VERB_CLASS)[NotificationLogVerb], NotificationLogClass>
>
type _IncompleteTableRefused = Expect<
  Equal<
    { sent: 'delivery' } extends Record<NotificationLogVerb, NotificationLogClass> ? true : false,
    false
  >
>

// ---------------------------------------------------------------------------
// Push device registry
// ---------------------------------------------------------------------------

// Both bundled stores are the port a consumer implements.
type _MemoryDevices = Expect<InMemoryPushDeviceStore extends IPushDeviceStore ? true : false>
type _RedisDevices = Expect<RedisPushDeviceStore extends IPushDeviceStore ? true : false>

// A listed device is the shared view, which carries no token and names neither tenant nor user.
type _DeviceList = Expect<
  Equal<Awaited<ReturnType<PushDeviceService['listForUser']>>, PushDeviceView[]>
>
type _DeviceRegister = Expect<
  Equal<Awaited<ReturnType<PushDeviceService['register']>>, { deviceId: string; isNew: boolean }>
>
type _DeviceUnregister = Expect<
  Equal<Awaited<ReturnType<PushDeviceService['unregister']>>, { isRemoved: boolean }>
>
type _DeviceView = Expect<
  Equal<keyof PushDeviceView, 'deviceId' | 'platform' | 'label' | 'registeredAt' | 'lastSeenAt'>
>
type _DeviceOptionKeys = Expect<
  Equal<keyof PushDevicesOptions, 'store' | 'maxDevicesPerUser' | 'idSecret'>
>

// ---------------------------------------------------------------------------
// Admin subpath — the reads of an operator console
// ---------------------------------------------------------------------------

declare const _admin: NotificationAdminService

type _AdminRegisterReturns = Expect<
  Equal<ReturnType<typeof BymaxNotificationAdminModule.forRoot>, DynamicModule>
>
type _AdminReads = Expect<
  Equal<
    keyof typeof _admin,
    | 'describeConfig'
    | 'listDeliveries'
    | 'listDeliveriesPlatform'
    | 'getPushDeviceCounts'
    | 'getPushDeviceCountsPlatform'
    | 'listTemplates'
    | 'previewTemplate'
    | 'sendTest'
    | 'sendTestPlatform'
  >
>
type _AdminConfigAnswer = Expect<
  Equal<Awaited<ReturnType<typeof _admin.describeConfig>>, NotificationAdminConfig>
>
type _AdminCountsAnswer = Expect<
  Equal<Awaited<ReturnType<typeof _admin.getPushDeviceCounts>>, { devices: number } | null>
>
type _AdminCountsPlatformAnswer = Expect<
  Equal<Awaited<ReturnType<typeof _admin.getPushDeviceCountsPlatform>>, { devices: number } | null>
>
type _AdminListAnswer = Expect<
  Equal<Awaited<ReturnType<typeof _admin.listDeliveries>>, DeliveryPage>
>
type _AdminSendTestAnswer = Expect<
  Equal<Awaited<ReturnType<typeof _admin.sendTest>>, AdminSendTestResult>
>
type _AdminSendTestPlatformAnswer = Expect<
  Equal<Awaited<ReturnType<typeof _admin.sendTestPlatform>>, AdminSendTestResult>
>
// A platform input carries no tenant; the platform listing names its source; a record's tenant is
// null for the platform's own entry.
type _AdminPlatformInputHasNoTenant = Expect<
  Equal<
    'tenantId' extends keyof Parameters<typeof _admin.sendTestPlatform>[0] ? true : false,
    false
  >
>
type _AdminSource = Expect<Equal<AdminDeliverySource, 'tenants' | 'platform'>>
type _RecordTenant = Expect<Equal<DeliveryRecord['tenantId'], string | null | undefined>>
type _AdminSendTestAnswerIsAMessageId = Expect<Equal<keyof AdminSendTestResult, 'messageId'>>
// A preview says what sandbox it needs: the empty string, nothing allowed.
type _PreviewSandbox = Expect<Equal<TemplatePreview['requiredSandbox'], ''>>

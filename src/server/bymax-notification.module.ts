/**
 * @fileoverview The `BymaxNotificationModule` dynamic module.
 * @layer infrastructure
 *
 * Registers only the channels the consumer configures (opt-in), wiring each
 * provider/storage/renderer/repository under a `Symbol` DI token. `forRoot` is
 * fully synchronous and registers a channel's token only when that channel is
 * present. `forRootAsync` resolves the consumer options through DI: because the
 * configured channels are unknown until the factory runs, it registers every
 * channel token (an absent channel resolves to `null`) and registers the channel
 * services as factories that resolve to `undefined` when their channel is absent —
 * mirroring the sync rule, so `NotificationService` reports the channel disabled.
 */

import { Logger, Module } from '@nestjs/common'
import type {
  ClassProvider,
  DynamicModule,
  FactoryProvider,
  Type,
  ValueProvider
} from '@nestjs/common'

import { NotificationCapabilitiesContributor } from './bymax-notification.capabilities'
import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_EMAIL_PROVIDER,
  BYMAX_NOTIFICATION_LOG_REPOSITORY,
  BYMAX_NOTIFICATION_OBSERVER,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_OTP_STORAGE,
  BYMAX_NOTIFICATION_INBOX_ANNOUNCER,
  BYMAX_NOTIFICATION_INBOX_STORE,
  BYMAX_NOTIFICATION_PREFERENCE_STORE,
  BYMAX_NOTIFICATION_PUSH_DEVICE_STORE,
  BYMAX_NOTIFICATION_PUSH_PROVIDER,
  BYMAX_NOTIFICATION_TEMPLATE_RENDERER
} from './bymax-notification.constants'
import { resolveOptions } from './config/resolved-options'
import type { ResolvedNotificationOptions } from './config/resolved-options'
import { snapshotOptions } from './config/snapshot-options'
import { validateOptions } from './config/validate-options'
import { NOTIFICATION_LOG_EVENTS } from './constants/log-events.constants'
import { InboxService } from './inbox/inbox.service'
import type { IEmailProvider } from './interfaces/email-provider.interface'
import type { IEmailTemplateRenderer } from './interfaces/email-template-renderer.interface'
import type { IInboxAnnouncer } from './interfaces/inbox-announcer.interface'
import type { IInboxStore } from './interfaces/inbox-store.interface'
import type { INotificationLogRepository } from './interfaces/notification-log-repository.interface'
import type {
  BymaxNotificationModuleAsyncOptions,
  BymaxNotificationModuleOptions
} from './interfaces/notification-module-options.interface'
import type { INotificationObserver } from './interfaces/notification-observer.interface'
import type { INotificationPreferenceStore } from './interfaces/notification-preference-store.interface'
import type { IOtpStorage } from './interfaces/otp-storage.interface'
import type { IPushDeviceStore } from './interfaces/push-device-store.interface'
import type { IPushProvider } from './interfaces/push-provider.interface'
import { NotificationPreferencesService } from './preferences/notification-preferences.service'
import { DefaultTemplateRenderer } from './providers/default-template-renderer'
import { EscapingLogRepository } from './providers/escaping-log-repository'
import { NoOpNotificationLogRepository } from './providers/no-op-notification-log.repository'
import { PushDeviceService } from './push/push-device.service'
import { EmailService } from './services/email.service'
import { NotificationService } from './services/notification.service'
import { OtpService } from './services/otp.service'
import { PushService } from './services/push.service'
import { readHostName } from './utils/host-name'
import { logEvent } from './utils/log-event'
import { asProviderValue } from './utils/read-options'

/** A DI provider that carries a `provide` token (excludes bare-class providers). */
type TokenProvider = ClassProvider | ValueProvider | FactoryProvider

/**
 * Internal token holding the validated RAW async options. Unlike
 * `BYMAX_NOTIFICATION_OPTIONS` (scalar, frozen, service-facing), the raw options
 * still carry the provider/storage/renderer/repository instances the channel
 * token factories need. Module-private — never exported.
 */
const RAW_NOTIFICATION_OPTIONS = Symbol('RAW_NOTIFICATION_OPTIONS')

/**
 * Multi-channel notification module.
 *
 * @example
 * ```ts
 * BymaxNotificationModule.forRoot({
 *   email: { provider: new ResendEmailProvider({ apiKey }), defaultFrom: 'noreply@acme.com' }
 * })
 * ```
 */
@Module({})
export class BymaxNotificationModule {
  private static readonly logger = new Logger(BymaxNotificationModule.name)

  /**
   * Logs one warning when the OTP channel stores codes in plaintext, i.e. `otp.codeSecret`
   * is not configured. A reader of the store would see every live code.
   */
  private static warnPlaintextCodes(resolved: Readonly<ResolvedNotificationOptions>): void {
    if (resolved.otp && !resolved.otp.digestCode) {
      logEvent(
        BymaxNotificationModule.logger,
        'warn',
        NOTIFICATION_LOG_EVENTS.PLAINTEXT_OTP_CODES,
        '[BYMAX_NOTIFICATION_PLAINTEXT_OTP_CODES] otp.codeSecret is not set: OTP codes are stored in plaintext. ' +
          'Set otp.codeSecret (at least 32 bytes) to store an HMAC-SHA-256 digest instead.'
      )
    }
  }

  /**
   * Logs one warning when `global.redisNamespace` is set. The option is resolved and read by nothing:
   * `RedisOtpStorage` is built by the host and takes its own `namespace`, so a host that set only the
   * global one writes under the default prefix. Whether the value differs from the default cannot be
   * known without the host's storage instance, so the warning does not compare and never writes the
   * value.
   */
  private static warnRedisNamespaceUnused(options: BymaxNotificationModuleOptions): void {
    if (options.global?.redisNamespace !== undefined) {
      logEvent(
        BymaxNotificationModule.logger,
        'warn',
        NOTIFICATION_LOG_EVENTS.REDIS_NAMESPACE_UNUSED,
        '[BYMAX_NOTIFICATION_REDIS_NAMESPACE_UNUSED] global.redisNamespace is deprecated and does not reach ' +
          'RedisOtpStorage: pass the `namespace` constructor option of RedisOtpStorage instead.'
      )
    }
  }

  /**
   * Registers the module synchronously from static options.
   *
   * @param options - The channel configuration; at least one channel is required.
   * @returns A global `DynamicModule` exposing only the configured channels' tokens.
   * @throws Error When validation fails (no channel, malformed channel, or an unsupported channel).
   */
  static forRoot(options: BymaxNotificationModuleOptions): DynamicModule {
    // A copy, so the options that are validated are the options that are used.
    const own = snapshotOptions(options)
    validateOptions(own)
    const resolved = resolveOptions(own)
    this.warnPlaintextCodes(resolved)
    this.warnRedisNamespaceUnused(own)
    const tokenProviders = this.buildProviders(own, resolved)
    const serviceProviders = this.buildServiceProviders(resolved)
    logEvent(
      this.logger,
      'log',
      NOTIFICATION_LOG_EVENTS.BOOTSTRAP_OK,
      `[BYMAX_NOTIFICATION_MODULE_BOOTSTRAP_OK] Initialized with channels: ${activeChannels(resolved).join(', ')}`
    )
    return {
      module: BymaxNotificationModule,
      global: true,
      providers: [...tokenProviders, ...serviceProviders, NotificationCapabilitiesContributor],
      exports: [...tokenProviders.map((provider) => provider.provide), ...serviceProviders]
    }
  }

  /**
   * Registers the module with options resolved at runtime through DI.
   *
   * Only the `useFactory` + `inject` form is supported — `useClass`/`useExisting`
   * are rejected with an explicit error. The factory runs once (under an internal
   * token); every channel token and all three services derive from its result, so
   * a `ConfigService`-driven async bootstrap wires the same graph as `forRoot`.
   *
   * @param asyncOptions - The async options factory and its dependencies.
   * @returns A global `DynamicModule` exposing the resolved options token, every
   * channel token, and the three services.
   * @throws Error When `useClass`/`useExisting` is supplied, or `useFactory` is missing.
   */
  static forRootAsync(asyncOptions: BymaxNotificationModuleAsyncOptions): DynamicModule {
    assertUseFactory(asyncOptions)
    const rawOptionsProvider: FactoryProvider = {
      provide: RAW_NOTIFICATION_OPTIONS,
      useFactory: async (...args: never[]): Promise<BymaxNotificationModuleOptions> => {
        const options = snapshotOptions(await asyncOptions.useFactory(...args))
        validateOptions(options)
        return asProviderValue(options)
      },
      inject: asyncOptions.inject ?? []
    }
    const tokenProviders = this.buildAsyncTokenProviders()
    const serviceProviders = this.buildAsyncServiceProviders()
    return {
      module: BymaxNotificationModule,
      global: true,
      imports: asyncOptions.imports ?? [],
      providers: [
        rawOptionsProvider,
        ...tokenProviders,
        ...serviceProviders,
        NotificationCapabilitiesContributor
      ],
      exports: [
        BYMAX_NOTIFICATION_OPTIONS,
        BYMAX_NOTIFICATION_LOG_REPOSITORY,
        BYMAX_NOTIFICATION_AUDIT_SINK,
        BYMAX_NOTIFICATION_EMAIL_PROVIDER,
        BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
        BYMAX_NOTIFICATION_OTP_STORAGE,
        BYMAX_NOTIFICATION_PUSH_PROVIDER,
        BYMAX_NOTIFICATION_PREFERENCE_STORE,
        BYMAX_NOTIFICATION_INBOX_STORE,
        BYMAX_NOTIFICATION_INBOX_ANNOUNCER,
        BYMAX_NOTIFICATION_PUSH_DEVICE_STORE,
        EmailService,
        OtpService,
        PushService,
        PushDeviceService,
        NotificationPreferencesService,
        InboxService,
        NotificationService
      ]
    }
  }

  /**
   * Builds the async channel-service providers, mirroring the conditional wiring of
   * the sync path. `EmailService`/`OtpService` are factory providers that resolve to
   * `undefined` when their required channel dependency (the email provider / OTP
   * storage token) is absent, so the `@Optional()`-injected `NotificationService`
   * keeps throwing `CHANNEL_DISABLED` for that channel and `getEnabledChannels()`
   * omits it. `NotificationService` is always registered.
   */
  private static buildAsyncServiceProviders(): Array<FactoryProvider | Type<unknown>> {
    return [
      {
        provide: EmailService,
        useFactory: (
          options: ResolvedNotificationOptions,
          provider: IEmailProvider | null,
          renderer: IEmailTemplateRenderer,
          auditLog: INotificationLogRepository,
          preferences: NotificationPreferencesService,
          observer?: INotificationObserver
        ): EmailService | undefined =>
          provider
            ? new EmailService(options, provider, renderer, auditLog, observer, preferences)
            : undefined,
        inject: [
          BYMAX_NOTIFICATION_OPTIONS,
          BYMAX_NOTIFICATION_EMAIL_PROVIDER,
          BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
          BYMAX_NOTIFICATION_AUDIT_SINK,
          NotificationPreferencesService,
          { token: BYMAX_NOTIFICATION_OBSERVER, optional: true }
        ]
      },
      {
        provide: OtpService,
        useFactory: (
          options: ResolvedNotificationOptions,
          storage: IOtpStorage | null,
          auditLog: INotificationLogRepository,
          emailService?: EmailService,
          observer?: INotificationObserver
        ): OtpService | undefined =>
          storage ? new OtpService(options, storage, auditLog, emailService, observer) : undefined,
        inject: [
          BYMAX_NOTIFICATION_OPTIONS,
          BYMAX_NOTIFICATION_OTP_STORAGE,
          BYMAX_NOTIFICATION_AUDIT_SINK,
          EmailService,
          { token: BYMAX_NOTIFICATION_OBSERVER, optional: true }
        ]
      },
      pushServiceProvider(),
      PushDeviceService,
      NotificationPreferencesService,
      InboxService,
      NotificationService
    ]
  }

  /** The optional stores of the async path. */
  private static asyncStoreProviders(): FactoryProvider[] {
    return [
      BymaxNotificationModule.asyncPreferenceStoreProvider(),
      asyncInboxStoreProvider(),
      asyncInboxAnnouncerProvider(),
      asyncPushDeviceStoreProvider()
    ]
  }

  /** The preference store of the async path: `null` without the `preferences` option. */
  private static asyncPreferenceStoreProvider(): FactoryProvider {
    return {
      provide: BYMAX_NOTIFICATION_PREFERENCE_STORE,
      useFactory: (raw: BymaxNotificationModuleOptions): INotificationPreferenceStore | null =>
        raw.preferences ? instantiate(raw.preferences.store) : null,
      inject: [RAW_NOTIFICATION_OPTIONS]
    }
  }

  /**
   * Builds the async channel-token factories. Each derives from the validated raw
   * options under {@link RAW_NOTIFICATION_OPTIONS}: an unconfigured email/OTP token
   * resolves to `null` (the owning service guards against it), the audit token
   * defaults to {@link NoOpNotificationLogRepository}, and the renderer defaults to
   * {@link DefaultTemplateRenderer}.
   */
  private static buildAsyncTokenProviders(): FactoryProvider[] {
    return [
      {
        provide: BYMAX_NOTIFICATION_OPTIONS,
        useFactory: (
          raw: BymaxNotificationModuleOptions
        ): Readonly<ResolvedNotificationOptions> => {
          const resolved = resolveOptions(raw)
          BymaxNotificationModule.warnPlaintextCodes(resolved)
          BymaxNotificationModule.warnRedisNamespaceUnused(raw)
          return resolved
        },
        inject: [RAW_NOTIFICATION_OPTIONS]
      },
      {
        provide: BYMAX_NOTIFICATION_LOG_REPOSITORY,
        useFactory: (raw: BymaxNotificationModuleOptions): INotificationLogRepository =>
          raw.audit ? instantiate(raw.audit.repository) : new NoOpNotificationLogRepository(),
        inject: [RAW_NOTIFICATION_OPTIONS]
      },
      auditSinkProvider(),
      {
        provide: BYMAX_NOTIFICATION_EMAIL_PROVIDER,
        useFactory: (raw: BymaxNotificationModuleOptions): IEmailProvider | null =>
          raw.email ? instantiate(raw.email.provider) : null,
        inject: [RAW_NOTIFICATION_OPTIONS]
      },
      {
        provide: BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
        useFactory: (raw: BymaxNotificationModuleOptions): IEmailTemplateRenderer =>
          raw.email?.templateRenderer
            ? instantiate(raw.email.templateRenderer)
            : new DefaultTemplateRenderer({}),
        inject: [RAW_NOTIFICATION_OPTIONS]
      },
      {
        provide: BYMAX_NOTIFICATION_OTP_STORAGE,
        useFactory: (raw: BymaxNotificationModuleOptions): IOtpStorage | null =>
          raw.otp ? instantiate(raw.otp.storage) : null,
        inject: [RAW_NOTIFICATION_OPTIONS]
      },
      {
        provide: BYMAX_NOTIFICATION_PUSH_PROVIDER,
        useFactory: (raw: BymaxNotificationModuleOptions): IPushProvider | null =>
          raw.push ? instantiate(raw.push.provider) : null,
        inject: [RAW_NOTIFICATION_OPTIONS]
      },
      ...BymaxNotificationModule.asyncStoreProviders()
    ]
  }

  /** Assembles the provider list for the configured channels. */
  private static buildProviders(
    options: BymaxNotificationModuleOptions,
    resolved: Readonly<ResolvedNotificationOptions>
  ): TokenProvider[] {
    const providers: TokenProvider[] = [
      { provide: BYMAX_NOTIFICATION_OPTIONS, useValue: resolved },
      options.audit?.repository
        ? resolveAsProvider(BYMAX_NOTIFICATION_LOG_REPOSITORY, options.audit.repository)
        : { provide: BYMAX_NOTIFICATION_LOG_REPOSITORY, useClass: NoOpNotificationLogRepository },
      auditSinkProvider()
    ]
    if (resolved.email && options.email) {
      providers.push(resolveAsProvider(BYMAX_NOTIFICATION_EMAIL_PROVIDER, options.email.provider))
      providers.push(resolveRenderer(options.email.templateRenderer))
    }
    if (resolved.otp && options.otp) {
      providers.push(resolveAsProvider(BYMAX_NOTIFICATION_OTP_STORAGE, options.otp.storage))
    }
    if (resolved.push && options.push) {
      providers.push(resolveAsProvider(BYMAX_NOTIFICATION_PUSH_PROVIDER, options.push.provider))
    }
    if (resolved.preferences && options.preferences) {
      providers.push(
        resolveAsProvider(BYMAX_NOTIFICATION_PREFERENCE_STORE, options.preferences.store)
      )
    }
    if (resolved.push?.devices && options.push?.devices) {
      providers.push(
        resolveAsProvider(BYMAX_NOTIFICATION_PUSH_DEVICE_STORE, options.push.devices.store)
      )
    }
    if (resolved.inbox && options.inbox) {
      providers.push(resolveAsProvider(BYMAX_NOTIFICATION_INBOX_STORE, options.inbox.store))
    }
    if (resolved.inbox && options.inbox?.announcer) {
      providers.push(resolveAsProvider(BYMAX_NOTIFICATION_INBOX_ANNOUNCER, options.inbox.announcer))
    }
    return providers
  }

  /**
   * Builds the channel service providers. `EmailService`/`OtpService` are
   * registered only when their channel is configured; `NotificationService` is
   * always registered (it injects the channel services with `@Optional()`).
   */
  private static buildServiceProviders(
    resolved: Readonly<ResolvedNotificationOptions>
  ): Type<unknown>[] {
    const services: Type<unknown>[] = []
    if (resolved.email) {
      services.push(EmailService)
    }
    if (resolved.otp) {
      services.push(OtpService)
    }
    if (resolved.push) {
      services.push(PushService)
    }
    services.push(
      PushDeviceService,
      NotificationPreferencesService,
      InboxService,
      NotificationService
    )
    return services
  }
}

/**
 * Lists the configured channels for the bootstrap log line. Validation guarantees
 * at least one delivery channel, so the result is always non-empty.
 */
function activeChannels(resolved: Readonly<ResolvedNotificationOptions>): string[] {
  const channels: string[] = []
  if (resolved.email) {
    channels.push('email')
  }
  if (resolved.otp) {
    channels.push('otp')
  }
  if (resolved.push) {
    channels.push('push')
  }
  return channels
}

/** The announcer of the async path: `null` when the `inbox` option names none. */
function asyncInboxAnnouncerProvider(): FactoryProvider {
  return {
    provide: BYMAX_NOTIFICATION_INBOX_ANNOUNCER,
    useFactory: (raw: BymaxNotificationModuleOptions): IInboxAnnouncer | null =>
      raw.inbox?.announcer ? instantiate(raw.inbox.announcer) : null,
    inject: [RAW_NOTIFICATION_OPTIONS]
  }
}

/** The device store of the async path: `null` without `push.devices`. */
function asyncPushDeviceStoreProvider(): FactoryProvider {
  return {
    provide: BYMAX_NOTIFICATION_PUSH_DEVICE_STORE,
    useFactory: (raw: BymaxNotificationModuleOptions): IPushDeviceStore | null =>
      raw.push?.devices ? instantiate(raw.push.devices.store) : null,
    inject: [RAW_NOTIFICATION_OPTIONS]
  }
}

/** The inbox store of the async path: `null` without the `inbox` option. */
function asyncInboxStoreProvider(): FactoryProvider {
  return {
    provide: BYMAX_NOTIFICATION_INBOX_STORE,
    useFactory: (raw: BymaxNotificationModuleOptions): IInboxStore | null =>
      raw.inbox ? instantiate(raw.inbox.store) : null,
    inject: [RAW_NOTIFICATION_OPTIONS]
  }
}

/**
 * The async provider of {@link PushService}: it resolves to `undefined` when no push provider is
 * configured, like the other channel services, so `NotificationService` reports the channel disabled.
 */
function pushServiceProvider(): FactoryProvider {
  return {
    provide: PushService,
    useFactory: (
      options: ResolvedNotificationOptions,
      provider: IPushProvider | null,
      auditLog: INotificationLogRepository,
      preferences: NotificationPreferencesService,
      observer?: INotificationObserver,
      deviceStore?: IPushDeviceStore | null
    ): PushService | undefined =>
      provider
        ? new PushService(options, provider, auditLog, observer, preferences, deviceStore)
        : undefined,
    inject: [
      BYMAX_NOTIFICATION_OPTIONS,
      BYMAX_NOTIFICATION_PUSH_PROVIDER,
      BYMAX_NOTIFICATION_AUDIT_SINK,
      NotificationPreferencesService,
      { token: BYMAX_NOTIFICATION_OBSERVER, optional: true },
      BYMAX_NOTIFICATION_PUSH_DEVICE_STORE
    ]
  }
}

/**
 * The provider of the repository every audit writer uses: the configured one, wrapped so that the
 * entries it receives are escaped. It is built from the public token, which keeps resolving to the
 * host's own instance.
 */
function auditSinkProvider(): FactoryProvider {
  return {
    provide: BYMAX_NOTIFICATION_AUDIT_SINK,
    useFactory: (repository: INotificationLogRepository): INotificationLogRepository =>
      new EscapingLogRepository(repository),
    inject: [BYMAX_NOTIFICATION_LOG_REPOSITORY]
  }
}

/** Builds the template-renderer provider, defaulting to {@link DefaultTemplateRenderer}. */
function resolveRenderer(renderer: unknown): TokenProvider {
  if (renderer === undefined) {
    return {
      provide: BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
      useFactory: (): DefaultTemplateRenderer => new DefaultTemplateRenderer({})
    }
  }
  return resolveAsProvider(BYMAX_NOTIFICATION_TEMPLATE_RENDERER, renderer)
}

/**
 * Wires a consumer-supplied instance OR class under a token. A class reference
 * becomes a `useClass` provider; a ready instance becomes a `useValue` provider.
 * Prefer passing instances — a class whose constructor needs runtime values
 * NestJS cannot resolve must be supplied as an instance.
 */
function resolveAsProvider(token: symbol, valueOrClass: unknown): ClassProvider | ValueProvider {
  if (isType(valueOrClass)) {
    return { provide: token, useClass: valueOrClass }
  }
  return { provide: token, useValue: valueOrClass }
}

/** Detects whether a provider value is a class/constructor (vs a ready instance). */
function isType(value: unknown): value is Type<unknown> {
  return typeof value === 'function'
}

/**
 * Validates the async options form. Only `useFactory` is wired; `useClass` and
 * `useExisting` are reserved and rejected here so a consumer never boots
 * believing an unwired form took effect. The cast reads fields the public type
 * does not declare, catching plain-JS callers that bypass the compiler.
 */
function assertUseFactory(asyncOptions: BymaxNotificationModuleAsyncOptions): void {
  const candidate = asyncOptions as { useClass?: unknown; useExisting?: unknown }
  if (candidate.useClass !== undefined || candidate.useExisting !== undefined) {
    throw new Error(
      '[BymaxNotificationModule] forRootAsync supports only `useFactory`; ' +
        '`useClass` / `useExisting` are not yet implemented.'
    )
  }
  if (typeof asyncOptions.useFactory !== 'function') {
    throw new Error('[BymaxNotificationModule] forRootAsync requires a `useFactory` function.')
  }
}

/**
 * Resolves an async provider value: a ready instance is returned unchanged, a
 * zero-argument class reference is instantiated. A class whose constructor declares
 * parameters cannot be `new`-ed without NestJS DI, so it fails fast with a clear
 * message instructing the consumer to pass a ready instance (mirrors the sync rule).
 *
 * @throws Error When the supplied class constructor declares required parameters.
 */
function instantiate<T>(valueOrClass: T | (new (...args: never[]) => T)): T {
  if (typeof valueOrClass !== 'function') {
    return valueOrClass
  }
  const ctor = valueOrClass as new (...args: never[]) => T
  if (ctor.length > 0) {
    throw new Error(
      `[BymaxNotificationModule] forRootAsync cannot construct '${readHostName(() => ctor.name)}': its constructor ` +
        'declares required parameters and would need NestJS DI. Pass a ready instance instead of ' +
        'a DI-dependent class in async mode.'
    )
  }
  return new ctor()
}

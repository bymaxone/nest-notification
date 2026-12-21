/**
 * @fileoverview Pins `BymaxNotificationModule.forRoot` and `forRootAsync`: the global DynamicModule,
 * the token and service providers registered per configured channel, the defaults for audit and
 * template renderer, and the errors for invalid configuration. It also covers the bootstrap log
 * and service resolution in a Nest testing module.
 * @layer infrastructure
 */

import { Logger, Module } from '@nestjs/common'
import type { DynamicModule, Provider } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_EMAIL_PROVIDER,
  BYMAX_NOTIFICATION_LOG_REPOSITORY,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_OTP_STORAGE,
  BYMAX_NOTIFICATION_TEMPLATE_RENDERER
} from './bymax-notification.constants'
import { BymaxNotificationModule } from './bymax-notification.module'
import type {
  BymaxNotificationModuleAsyncOptions,
  IEmailProvider,
  INotificationLogRepository,
  IOtpStorage
} from './interfaces'
import { NotificationException } from './errors/notification-exception'
import { DefaultTemplateRenderer } from './providers/default-template-renderer'
import { NoOpNotificationLogRepository } from './providers/no-op-notification-log.repository'
import { PushDeviceService } from './push/push-device.service'
import { InboxService } from './inbox/inbox.service'
import { NotificationPreferencesService } from './preferences/notification-preferences.service'
import { EmailService } from './services/email.service'
import { NotificationService } from './services/notification.service'
import { OtpService } from './services/otp.service'
import { loggedEvent, loggedText } from './__tests__/logged'

const emailProvider: IEmailProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async () => ({ messageId: 'x' })
}
const validEmail = { provider: emailProvider, defaultFrom: 'noreply@example.com' }

/** Minimal IOtpStorage stub used to exercise channel registration (no real storage). */
class FakeOtpStorage implements IOtpStorage {
  readonly name = 'fake'
  async set(): Promise<void> {}
  async get(): Promise<null> {
    return null
  }
  async consumeAttempt(): Promise<{ status: 'not_found' }> {
    return { status: 'not_found' }
  }
  async update(): Promise<void> {}
  async delete(): Promise<void> {}
  async tryAcquireCooldown(): Promise<boolean> {
    return true
  }
  async getCooldown(): Promise<number> {
    return 0
  }
  async clearCooldown(): Promise<void> {}
  isConfigured(): boolean {
    return true
  }
}
const auditRepository = {
  name: 'fake',
  create: async () => undefined
} as INotificationLogRepository

type AnyProvider = Provider & { provide?: unknown }
const findProvider = (module: DynamicModule, token: symbol): AnyProvider | undefined =>
  (module.providers as AnyProvider[] | undefined)?.find((provider) => provider.provide === token)

describe('BymaxNotificationModule.forRoot', () => {
  // The dynamic module must be global and self-identifying so NestJS registers it.
  it('should return a global DynamicModule', () => {
    const module = BymaxNotificationModule.forRoot({ email: validEmail })

    expect(module.module).toBe(BymaxNotificationModule)
    expect(module.global).toBe(true)
  })

  // Email-only config registers the 5 token providers (the options, the audit repository and its
  // escaping wrapper, the email provider and the renderer) + EmailService +
  // NotificationPreferencesService + InboxService + NotificationService.
  it('should register the token providers and email/notification services for email-only', () => {
    const module = BymaxNotificationModule.forRoot({ email: validEmail })

    // Ten providers a service injects, and the capability contributor a host finds by metadata.
    expect(module.providers).toHaveLength(11)
    expect(module.exports).toEqual([
      BYMAX_NOTIFICATION_OPTIONS,
      BYMAX_NOTIFICATION_LOG_REPOSITORY,
      BYMAX_NOTIFICATION_AUDIT_SINK,
      BYMAX_NOTIFICATION_EMAIL_PROVIDER,
      BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
      EmailService,
      PushDeviceService,
      NotificationPreferencesService,
      InboxService,
      NotificationService
    ])
  })

  // OtpService is registered (and exported) only when the OTP channel is configured.
  it('should register OtpService only for an OTP-configured module', () => {
    const emailOnly = BymaxNotificationModule.forRoot({ email: validEmail })
    const withOtp = BymaxNotificationModule.forRoot({ otp: { storage: new FakeOtpStorage() } })

    expect(emailOnly.exports).not.toContain(OtpService)
    expect(withOtp.exports).toContain(OtpService)
    expect(withOtp.exports).not.toContain(EmailService)
    expect(withOtp.exports).toContain(NotificationService)
  })

  // Unconfigured channels must not register their token.
  it('should not register the OTP storage token when otp is not configured', () => {
    const module = BymaxNotificationModule.forRoot({ email: validEmail })

    expect(findProvider(module, BYMAX_NOTIFICATION_OTP_STORAGE)).toBeUndefined()
  })

  // OTP-only config registers the storage token (and omits the email tokens).
  it('should register the OTP storage token when otp is configured', () => {
    const module = BymaxNotificationModule.forRoot({ otp: { storage: new FakeOtpStorage() } })

    expect(findProvider(module, BYMAX_NOTIFICATION_OTP_STORAGE)).toBeDefined()
    expect(findProvider(module, BYMAX_NOTIFICATION_EMAIL_PROVIDER)).toBeUndefined()
  })

  // A class reference must become a useClass provider so NestJS instantiates it.
  it('should wire a class provider with useClass', () => {
    const module = BymaxNotificationModule.forRoot({
      otp: { storage: FakeOtpStorage }
    })
    const provider = findProvider(module, BYMAX_NOTIFICATION_OTP_STORAGE)

    expect(provider).toHaveProperty('useClass', FakeOtpStorage)
  })

  // A ready instance must become a useValue provider so NestJS uses it as-is.
  it('should wire an instance provider with useValue', () => {
    const module = BymaxNotificationModule.forRoot({ email: validEmail })
    const provider = findProvider(module, BYMAX_NOTIFICATION_EMAIL_PROVIDER)

    expect(provider).toHaveProperty('useValue', emailProvider)
  })

  // With no audit config the no-op repository is registered as the default sink.
  it('should default the audit repository to the no-op implementation', () => {
    const module = BymaxNotificationModule.forRoot({ email: validEmail })
    const provider = findProvider(module, BYMAX_NOTIFICATION_LOG_REPOSITORY)

    expect(provider).toHaveProperty('useClass', NoOpNotificationLogRepository)
  })

  // A configured audit repository instance must be registered under its token.
  it('should register a configured audit repository', () => {
    const module = BymaxNotificationModule.forRoot({
      email: validEmail,
      audit: { repository: auditRepository }
    })
    const provider = findProvider(module, BYMAX_NOTIFICATION_LOG_REPOSITORY)

    expect(provider).toHaveProperty('useValue', auditRepository)
  })

  // With no template renderer configured the default renderer is wired via factory.
  it('should default the template renderer to a factory', () => {
    const module = BymaxNotificationModule.forRoot({ email: validEmail })
    const provider = findProvider(module, BYMAX_NOTIFICATION_TEMPLATE_RENDERER)

    expect(provider).toHaveProperty('useFactory')
  })

  // A configured renderer instance must be registered under its token directly.
  it('should register a configured template renderer instance', () => {
    const renderer = new DefaultTemplateRenderer({ templates: {} })
    const module = BymaxNotificationModule.forRoot({
      email: { ...validEmail, templateRenderer: renderer }
    })
    const provider = findProvider(module, BYMAX_NOTIFICATION_TEMPLATE_RENDERER)

    expect(provider).toHaveProperty('useValue', renderer)
  })

  // Validation runs first: an empty config throws before any provider is built.
  it('should throw for an empty configuration', () => {
    expect(() => BymaxNotificationModule.forRoot({})).toThrow(
      'At least one channel must be configured'
    )
  })

  // A successful bootstrap emits the BOOTSTRAP_OK log listing the active channels
  // joined by ", ". Asserting the exact `channels: email, otp` substring pins the
  // join separator (a `''` mutant would log `emailotp`) and the empty channel-list
  // seed (a non-empty seed would prepend a bogus channel before `email`).
  it('should emit a bootstrap log naming the active channels', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)

    BymaxNotificationModule.forRoot({ email: validEmail, otp: { storage: new FakeOtpStorage() } })

    const logged = loggedText(logSpy.mock.calls[0])
    expect(loggedEvent(logSpy.mock.calls[0])).toBe('NOTIFICATION_BOOTSTRAP_OK')
    expect(logged).toBe(
      '[BYMAX_NOTIFICATION_MODULE_BOOTSTRAP_OK] Initialized with channels: email, otp'
    )
  })

  // An email-only bootstrap lists ONLY 'email' — pins the `if (resolved.otp)` push
  // guard in activeChannels: a mutant forcing it true would append 'otp'.
  it('should list only email in the bootstrap log for an email-only module', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)

    BymaxNotificationModule.forRoot({ email: validEmail })

    const logged = loggedText(logSpy.mock.calls[0])
    expect(logged).toContain('channels: email')
    expect(logged).not.toContain('otp')
  })

  // An OTP-only bootstrap lists ONLY 'otp' — pins the `if (resolved.email)` push
  // guard in activeChannels: a mutant forcing it true would prepend 'email'.
  it('should list only otp in the bootstrap log for an otp-only module', () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)

    BymaxNotificationModule.forRoot({ otp: { storage: new FakeOtpStorage() } })

    const logged = loggedText(logSpy.mock.calls[0])
    expect(logged).toContain('channels: otp')
    expect(logged).not.toContain('email')
  })
})

describe('BymaxNotificationModule resolved options container', () => {
  // The resolved, frozen options must be globally available under their token.
  it('should expose the resolved options globally', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRoot({ email: validEmail })]
    }).compile()

    const options = moduleRef.get(BYMAX_NOTIFICATION_OPTIONS)
    expect(options.email?.defaultFrom).toBe('noreply@example.com')
    expect(Object.isFrozen(options)).toBe(true)
  })

  // The default renderer must resolve to a DefaultTemplateRenderer instance.
  it('should resolve the default template renderer', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRoot({ email: validEmail })]
    }).compile()

    expect(moduleRef.get(BYMAX_NOTIFICATION_TEMPLATE_RENDERER)).toBeInstanceOf(
      DefaultTemplateRenderer
    )
  })
})

const CONFIG = Symbol('CONFIG')

/** A tiny module exporting a config value, used to prove `forRootAsync` inject works. */
@Module({
  providers: [{ provide: CONFIG, useValue: { from: 'cfg@acme.com' } }],
  exports: [CONFIG]
})
class ConfigStubModule {}

describe('BymaxNotificationModule.forRootAsync', () => {
  // The async form returns a global module exposing every public token + service.
  it('should return a global module exposing the public tokens and services', () => {
    const module = BymaxNotificationModule.forRootAsync({
      useFactory: () => ({ email: validEmail })
    })

    expect(module.global).toBe(true)
    expect(module.imports).toEqual([])
    expect(module.exports).toEqual(
      expect.arrayContaining([
        BYMAX_NOTIFICATION_OPTIONS,
        BYMAX_NOTIFICATION_LOG_REPOSITORY,
        BYMAX_NOTIFICATION_EMAIL_PROVIDER,
        BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
        BYMAX_NOTIFICATION_OTP_STORAGE,
        EmailService,
        OtpService,
        NotificationService
      ])
    )
  })

  // imports and inject are passed through to the raw-options provider when supplied.
  it('should pass through imports and inject', () => {
    const module = BymaxNotificationModule.forRootAsync({
      imports: [],
      inject: ['CONFIG'],
      useFactory: () => ({ email: validEmail })
    })
    const provider = module.providers?.[0] as { inject?: unknown[] }

    expect(provider.inject).toEqual(['CONFIG'])
  })

  // The async factory must validate and resolve the options it produces.
  it('should validate and resolve options from the factory', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({ otp: { storage: new FakeOtpStorage() } })
        })
      ]
    }).compile()

    const options = moduleRef.get(BYMAX_NOTIFICATION_OPTIONS)
    expect(options.otp?.defaultLength).toBe(6)
  })

  // A full async config wires every channel token: instances pass through, classes instantiate.
  it('should wire every channel token from a full async config', async () => {
    const renderer = new DefaultTemplateRenderer({ templates: {} })
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({
            email: {
              provider: emailProvider,
              defaultFrom: 'noreply@example.com',
              templateRenderer: renderer
            },
            otp: { storage: FakeOtpStorage },
            audit: { repository: auditRepository }
          })
        })
      ]
    }).compile()

    expect(moduleRef.get(BYMAX_NOTIFICATION_EMAIL_PROVIDER)).toBe(emailProvider)
    expect(moduleRef.get(BYMAX_NOTIFICATION_OTP_STORAGE)).toBeInstanceOf(FakeOtpStorage)
    expect(moduleRef.get(BYMAX_NOTIFICATION_TEMPLATE_RENDERER)).toBe(renderer)
    expect(moduleRef.get(BYMAX_NOTIFICATION_LOG_REPOSITORY)).toBe(auditRepository)
    expect(moduleRef.get(EmailService)).toBeInstanceOf(EmailService)
    expect(moduleRef.get(OtpService)).toBeInstanceOf(OtpService)
  })

  // An OTP-only async config: email token is null, audit + renderer fall back to defaults.
  it('should default absent channels and audit in async mode', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({ otp: { storage: new FakeOtpStorage() } })
        })
      ]
    }).compile()

    expect(moduleRef.get(BYMAX_NOTIFICATION_EMAIL_PROVIDER)).toBeNull()
    expect(moduleRef.get(BYMAX_NOTIFICATION_OTP_STORAGE)).toBeInstanceOf(FakeOtpStorage)
    expect(moduleRef.get(BYMAX_NOTIFICATION_LOG_REPOSITORY)).toBeInstanceOf(
      NoOpNotificationLogRepository
    )
    expect(moduleRef.get(BYMAX_NOTIFICATION_TEMPLATE_RENDERER)).toBeInstanceOf(
      DefaultTemplateRenderer
    )
  })

  // An email-only async config resolves the OTP storage token to null.
  it('should resolve the otp storage token to null when otp is absent', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRootAsync({ useFactory: () => ({ email: validEmail }) })]
    }).compile()

    expect(moduleRef.get(BYMAX_NOTIFICATION_OTP_STORAGE)).toBeNull()
  })

  // The factory receives injected dependencies (e.g. a ConfigService) positionally.
  it('should resolve options from an injected dependency', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          imports: [ConfigStubModule],
          inject: [CONFIG],
          useFactory: (cfg: { from: string }) => ({
            email: { provider: emailProvider, defaultFrom: cfg.from }
          })
        })
      ]
    }).compile()

    expect(moduleRef.get(BYMAX_NOTIFICATION_OPTIONS).email?.defaultFrom).toBe('cfg@acme.com')
  })

  // The unsupported async forms fail fast with an explicit message. Asserting the
  // first sentence ('forRootAsync supports only `useFactory`') pins that string
  // fragment, which the 'not yet implemented' second fragment alone would not cover.
  it('should reject the useClass async form', () => {
    expect(() =>
      BymaxNotificationModule.forRootAsync({
        useClass: class {}
      } as unknown as BymaxNotificationModuleAsyncOptions)
    ).toThrow('forRootAsync supports only `useFactory`')
  })

  it('should reject the useExisting async form', () => {
    expect(() =>
      BymaxNotificationModule.forRootAsync({
        useExisting: 'SOME_TOKEN'
      } as unknown as BymaxNotificationModuleAsyncOptions)
    ).toThrow('not yet implemented')
  })

  it('should require a useFactory', () => {
    expect(() =>
      BymaxNotificationModule.forRootAsync({} as unknown as BymaxNotificationModuleAsyncOptions)
    ).toThrow('requires a `useFactory`')
  })
})

describe('BymaxNotificationModule.forRootAsync channel-absent invariant', () => {
  // Email-only async config: email works, OTP reports CHANNEL_DISABLED (no spurious service).
  it('should disable the otp channel when only email is configured async', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRootAsync({ useFactory: () => ({ email: validEmail }) })]
    }).compile()
    const notifications = moduleRef.get(NotificationService)

    expect(notifications.getEmail()).toBeInstanceOf(EmailService)
    expect(notifications.getEnabledChannels()).toEqual(['email'])
    expect(() => notifications.getOtp()).toThrow(NotificationException)
    expect(moduleRef.get(OtpService, { strict: false })).toBeUndefined()
  })

  // OTP-only async config: symmetric — OTP works, email reports CHANNEL_DISABLED.
  it('should disable the email channel when only otp is configured async', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({ otp: { storage: new FakeOtpStorage() } })
        })
      ]
    }).compile()
    const notifications = moduleRef.get(NotificationService)

    expect(notifications.getOtp()).toBeInstanceOf(OtpService)
    expect(notifications.getEnabledChannels()).toEqual(['otp'])
    expect(() => notifications.getEmail()).toThrow(NotificationException)
    expect(moduleRef.get(EmailService, { strict: false })).toBeUndefined()
  })

  // Both channels async: both services resolve and both are reported enabled.
  it('should enable both channels when email and otp are configured async', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({ email: validEmail, otp: { storage: new FakeOtpStorage() } })
        })
      ]
    }).compile()
    const notifications = moduleRef.get(NotificationService)

    expect(notifications.getEmail()).toBeInstanceOf(EmailService)
    expect(notifications.getOtp()).toBeInstanceOf(OtpService)
    expect(notifications.getEnabledChannels()).toEqual(['email', 'otp'])
  })

  // A DI-dependent class (required ctor params) must fail fast with a clear message.
  // Asserting all three concatenated fragments — the leading 'cannot construct' (with
  // the ctor name), the middle 'Pass a ready instance', and the trailing 'a DI-
  // dependent class in async mode' — pins every piece against per-fragment emptied
  // -string mutants.
  it('should fail fast when a class with required ctor params is passed async', async () => {
    class NeedsDiDependency {
      constructor(readonly dependency: unknown) {}
    }

    let message = ''
    try {
      await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRootAsync({
            useFactory: () => ({ otp: { storage: NeedsDiDependency as unknown as IOtpStorage } })
          })
        ]
      }).compile()
    } catch (error) {
      message = (error as Error).message
    }

    expect(message).toContain("cannot construct 'NeedsDiDependency'")
    expect(message).toContain('Pass a ready instance')
    expect(message).toContain('a DI-dependent class in async mode')
  })

  // A zero-argument class is still instantiated through the async path.
  it('should instantiate a zero-argument class in async mode', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRootAsync({
          useFactory: () => ({ otp: { storage: FakeOtpStorage } })
        })
      ]
    }).compile()

    expect(moduleRef.get(OtpService)).toBeInstanceOf(OtpService)
  })
})

describe('BymaxNotificationModule service wiring (smoke)', () => {
  // An email-only consumer can resolve EmailService + NotificationService; OtpService is absent.
  it('should resolve EmailService and NotificationService but not OtpService for email-only', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRoot({ email: validEmail })]
    }).compile()

    expect(moduleRef.get(EmailService)).toBeInstanceOf(EmailService)
    expect(moduleRef.get(NotificationService)).toBeInstanceOf(NotificationService)
    expect(() => moduleRef.get(OtpService)).toThrow()
  })

  // An OTP-only consumer can resolve OtpService + NotificationService; EmailService is absent.
  it('should resolve OtpService and NotificationService but not EmailService for otp-only', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxNotificationModule.forRoot({ otp: { storage: new FakeOtpStorage() } })]
    }).compile()

    expect(moduleRef.get(OtpService)).toBeInstanceOf(OtpService)
    expect(moduleRef.get(NotificationService)).toBeInstanceOf(NotificationService)
    expect(() => moduleRef.get(EmailService)).toThrow()
  })
})

/**
 * @fileoverview Holds the configuration answer to presence, names and numbers: the domain of the
 * sender and never its mailbox, the credential state of push from two instants, a provider that
 * throws counted as not configured, and absent channels answered without throwing.
 * @layer admin
 */

import type { ResolvedNotificationOptions } from '@bymax-one/nest-notification'

import { buildConfig, domainOf } from './admin-config'
import type { AdminSources } from './admin-config'
import { resolveAdminOptions } from './admin-options'
import type { ResolvedAdminOptions } from './admin-options'

let OPTIONS: ResolvedAdminOptions

beforeAll(() => {
  OPTIONS = resolveAdminOptions()
})

const bare = (patch: Partial<AdminSources> = {}): AdminSources => ({
  resolved: { global: { defaultLocale: 'en' } } as unknown as ResolvedNotificationOptions,
  emailProvider: null,
  otpStorage: null,
  pushProvider: null,
  pushObservation: null,
  logRepository: null,
  isLogReadable: false,
  ...patch
})

const pushSources = (
  observation: { lastAcceptedAt: number | null; lastRefusedAt: number | null } | null,
  isConfigured = true
): AdminSources =>
  bare({
    resolved: {
      push: isConfigured ? { defaultTtlSeconds: 60 } : undefined
    } as unknown as ResolvedNotificationOptions,
    pushProvider: { name: 'expo', isConfigured: () => true, send: jest.fn() },
    pushObservation: observation
  })

describe('domainOf', () => {
  it.each([
    ['noreply@Acme.com', 'acme.com'],
    ['Acme <noreply@acme.com>', 'acme.com'],
    ['Acme <noreply@acme.com> ', 'acme.com'],
    ['noreply@acme.com ', 'acme.com'],
    ['noreply@ acme.com', 'acme.com'],
    ['a@b', 'b'],
    ['a@mail.sub-domain.example.org', 'mail.sub-domain.example.org']
  ])('should answer the domain of %s', (from, domain) => {
    expect(domainOf(from)).toBe(domain)
  })

  it.each([
    'noreply',
    '',
    'a@',
    'a@-bad.com',
    'a@b c.com',
    'a@"x".com',
    'a@b.com?x=1',
    'a@acme.com>x',
    'a@acme.com> x'
  ])('should answer null for %p, never a fragment of it', (from) => {
    expect(domainOf(from)).toBeNull()
  })
})

describe('buildConfig', () => {
  it('should answer every absent channel without throwing', async () => {
    expect(await buildConfig(bare(), OPTIONS)).toEqual({
      email: {
        isConfigured: false,
        provider: null,
        isProviderConfigured: false,
        isReachable: null,
        defaultFromDomain: null,
        maxRecipients: null,
        maxAttachmentBytes: null
      },
      otp: {
        isConfigured: false,
        storage: null,
        isCodeDigestEnabled: false,
        isStrictPurposes: false,
        isConsumeOnVerify: false,
        defaults: null,
        purposes: []
      },
      push: {
        isConfigured: false,
        provider: null,
        credentialState: 'missing',
        lastAcceptedAt: null,
        lastRefusedAt: null,
        defaultTtlSeconds: null
      },
      deliveryLog: {
        isReadable: false,
        repository: 'none',
        retentionSeconds: null,
        maxEntriesPerTenant: null
      },
      testSendCooldownSeconds: null,
      bounds: {
        maxWindowMs: 604_800_000,
        defaultLimit: 50,
        maxLimit: 100,
        maxPreviewBytes: 262_144,
        timeoutMs: 5_000
      }
    })
  })

  it('should count a provider that throws as not configured', async () => {
    const config = await buildConfig(
      bare({
        resolved: { email: { defaultFrom: 'a@b.com' } } as unknown as ResolvedNotificationOptions,
        emailProvider: {
          name: 'relay',
          isConfigured: () => {
            throw new Error('boom')
          },
          send: jest.fn()
        }
      }),
      OPTIONS
    )

    expect(config.email.isProviderConfigured).toBe(false)
    expect(config.email.isReachable).toBeNull()
  })

  it('should report reachability from the shared verification', async () => {
    const provider = {
      name: 'relay',
      isConfigured: () => true,
      send: jest.fn(),
      verify: jest.fn(async () => undefined)
    }
    const sources = bare({
      resolved: { email: { defaultFrom: 'a@b.com' } } as unknown as ResolvedNotificationOptions,
      emailProvider: provider
    })

    expect((await buildConfig(sources, OPTIONS)).email.isReachable).toBe(true)
    expect((await buildConfig(sources, OPTIONS)).email.isReachable).toBe(true)
    expect(provider.verify).toHaveBeenCalledTimes(1)
  })

  it('should report a failed verification as not reachable', async () => {
    const provider = {
      name: 'relay',
      isConfigured: () => true,
      send: jest.fn(),
      verify: jest.fn(async () => {
        throw new Error('down')
      })
    }

    const config = await buildConfig(
      bare({
        resolved: { email: { defaultFrom: 'a@b.com' } } as unknown as ResolvedNotificationOptions,
        emailProvider: provider
      }),
      OPTIONS
    )

    expect(config.email.isReachable).toBe(false)
  })

  describe('push credential state', () => {
    it.each([
      ['nothing observed', { lastAcceptedAt: null, lastRefusedAt: null }, null],
      ['no observation at all', null, null],
      ['only accepted', { lastAcceptedAt: 5, lastRefusedAt: null }, 'ok'],
      ['only refused', { lastAcceptedAt: null, lastRefusedAt: 5 }, 'refused'],
      ['refused after accepted', { lastAcceptedAt: 5, lastRefusedAt: 6 }, 'refused'],
      ['accepted after refused', { lastAcceptedAt: 6, lastRefusedAt: 5 }, 'ok'],
      ['both at the same instant', { lastAcceptedAt: 5, lastRefusedAt: 5 }, 'ok']
    ])('should answer %s as %s', async (_name, observation, state) => {
      const { push } = await buildConfig(pushSources(observation), OPTIONS)

      expect(push.credentialState).toBe(state)
      expect(push.lastAcceptedAt).toBe(observation?.lastAcceptedAt ?? null)
      expect(push.lastRefusedAt).toBe(observation?.lastRefusedAt ?? null)
      expect(push.defaultTtlSeconds).toBe(60)
    })

    it('should answer missing for a channel that is not configured, even with nothing observed', async () => {
      const { push } = await buildConfig(
        pushSources({ lastAcceptedAt: null, lastRefusedAt: null }, false),
        OPTIONS
      )

      expect(push.credentialState).toBe('missing')
    })

    it('should answer missing for a channel that is not configured, whatever was observed', async () => {
      const { push } = await buildConfig(
        pushSources({ lastAcceptedAt: 5, lastRefusedAt: null }, false),
        OPTIONS
      )

      expect(push.credentialState).toBe('missing')
    })
  })

  describe('otp', () => {
    const otpResolved = (digestCode?: unknown): ResolvedNotificationOptions =>
      ({
        otp: {
          defaultLength: 6,
          defaultCodeType: 'numeric',
          defaultTtlSeconds: 300,
          defaultMaxAttempts: 5,
          resendCooldownSeconds: 60,
          strictPurposes: true,
          consumeOnVerify: false,
          digestCode,
          perPurpose: { custom_purpose: {}, email_verification: {} },
          resolveForPurpose: (purpose: string) => ({
            length: purpose.length,
            codeType: 'numeric',
            ttlSeconds: 1,
            maxAttempts: 2,
            resendCooldownSeconds: 3
          })
        }
      }) as unknown as ResolvedNotificationOptions

    it('should list canonical and custom purposes once, sorted, flagging the canonical ones', async () => {
      const { otp } = await buildConfig(
        bare({ resolved: otpResolved(), otpStorage: { name: 'redis' } as never }),
        OPTIONS
      )

      const names = otp.purposes.map((p) => p.purpose)
      expect(names).toEqual([...new Set(names)].sort())
      expect(otp.purposes.find((p) => p.purpose === 'custom_purpose')?.isCanonical).toBe(false)
      expect(otp.purposes.find((p) => p.purpose === 'email_verification')?.isCanonical).toBe(true)
      expect(otp.storage).toBe('redis')
      expect(otp.defaults).toEqual({
        length: 6,
        codeType: 'numeric',
        ttlSeconds: 300,
        maxAttempts: 5,
        resendCooldownSeconds: 60
      })
      expect(otp.isStrictPurposes).toBe(true)
      expect(otp.isConsumeOnVerify).toBe(false)
    })

    it('should report a digest as enabled, never its secret', async () => {
      const secret = 'code-secret-value-0123456789abcdef-secret'
      const { otp } = await buildConfig(bare({ resolved: otpResolved({ secret }) }), OPTIONS)

      expect(otp.isCodeDigestEnabled).toBe(true)
      expect(otp.storage).toBeNull()
      expect(JSON.stringify(otp)).not.toContain('secret')
    })

    it('should report a digest as disabled when none is configured', async () => {
      const { otp } = await buildConfig(bare({ resolved: otpResolved() }), OPTIONS)

      expect(otp.isConfigured).toBe(true)
      expect(otp.isCodeDigestEnabled).toBe(false)
    })

    it('should name the storage of a channel that is not configured', async () => {
      const { otp } = await buildConfig(bare({ otpStorage: { name: 'redis' } as never }), OPTIONS)

      expect(otp.isConfigured).toBe(false)
      expect(otp.storage).toBe('redis')
    })
  })

  it('should name the repository and its readability', async () => {
    const { deliveryLog } = await buildConfig(
      bare({ logRepository: { name: 'prisma' } as never, isLogReadable: true }),
      OPTIONS
    )

    expect(deliveryLog).toEqual({
      isReadable: true,
      repository: 'prisma',
      retentionSeconds: null,
      maxEntriesPerTenant: null
    })
  })
})

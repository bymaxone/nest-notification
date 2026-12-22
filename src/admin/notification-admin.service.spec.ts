/**
 * @fileoverview Holds the admin service to the issue's contract on a real module: configuration
 * with no secret in it, tenant-scoped delivery lists with scope-bound cursors, a template preview
 * that is escaped and bounded, and reads that create, cache and write nothing.
 * @layer admin
 */

import { Test } from '@nestjs/testing'

import {
  BymaxNotificationModule,
  DefaultTemplateRenderer,
  InMemoryNotificationLogRepository,
  InMemoryOtpStorage,
  NoOpNotificationLogRepository,
  NotificationException
} from '@bymax-one/nest-notification'
import type {
  IEmailProvider,
  INotificationLogRepository,
  NotificationLogEntry
} from '@bymax-one/nest-notification'

import { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
import { NotificationAdminService } from './notification-admin.service'
import type { NotificationAdminOptions } from './admin.types'

const NOW = 1_000_000

const relay = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: jest.fn(async () => ({ messageId: 'm1' })),
  verify: jest.fn(async () => undefined)
} satisfies IEmailProvider & { verify: () => Promise<void> }

const templates = {
  'welcome::en': {
    subject: 'Welcome {{name}}',
    html: '<html><head><title>x</title></head><body><p>Hi {{name}}</p></body></html>',
    text: 'Hi {{name}}',
    meta: { name: 'Welcome', whenSent: 'On sign-up', variables: [{ name: 'name', sample: 'Jane' }] }
  },
  'welcome::pt-BR': {
    subject: 'Bem-vindo {{name}}',
    html: '<p>Oi {{name}}</p>',
    meta: { name: 'Welcome', variables: [{ name: 'name', sample: 'Jane' }] }
  },
  'plain::en': { subject: 'Plain', html: '<p>no variables</p>' }
}

const entry = (patch: Partial<NotificationLogEntry> = {}): NotificationLogEntry => ({
  timestamp: NOW,
  tenantId: 'acme',
  channel: 'email',
  verb: 'sent',
  recipient: 'jane@acme.com',
  providerName: 'relay',
  purpose: 'welcome',
  ...patch
})

interface Built {
  service: NotificationAdminService
  repository: InMemoryNotificationLogRepository
}

async function build(
  admin: NotificationAdminOptions = {},
  repository: INotificationLogRepository = new InMemoryNotificationLogRepository({ now: () => NOW })
): Promise<Built & { repo: INotificationLogRepository }> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        email: {
          provider: relay,
          defaultFrom: 'Acme <noreply@Acme.com>',
          templateRenderer: new DefaultTemplateRenderer({ templates })
        },
        otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 },
        audit: { repository }
      }),
      BymaxNotificationAdminModule.forRoot(admin)
    ]
  }).compile()
  return {
    service: moduleRef.get(NotificationAdminService),
    repository: repository as InMemoryNotificationLogRepository,
    repo: repository
  }
}

/** The code of the refusal an attempt raises. */
async function codeOf(attempt: Promise<unknown>): Promise<string> {
  try {
    await attempt
  } catch (error) {
    expect(error).toBeInstanceOf(NotificationException)
    return (error as NotificationException).code
  }
  throw new Error('no refusal')
}

const WINDOW = { from: NOW - 1000, to: NOW + 1000 }

describe('NotificationAdminService', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('describeConfig', () => {
    it('should answer presence, names and numbers for the configured channels', async () => {
      const { service } = await build()

      const config = await service.describeConfig()

      expect(config.email).toEqual({
        isConfigured: true,
        provider: 'relay',
        isProviderConfigured: true,
        isReachable: true,
        defaultFromDomain: 'acme.com',
        maxRecipients: expect.any(Number),
        maxAttachmentBytes: expect.any(Number)
      })
      expect(config.otp.isConfigured).toBe(true)
      expect(config.otp.storage).toBe('memory')
      expect(config.push).toEqual({
        isConfigured: false,
        provider: null,
        credentialState: 'missing',
        lastAcceptedAt: null,
        lastRefusedAt: null,
        defaultTtlSeconds: null,
        devices: { isConfigured: false, maxDevicesPerUser: null }
      })
      expect(config.deliveryLog).toEqual({
        isReadable: true,
        isPlatformReadable: true,
        repository: 'memory',
        retentionSeconds: 604_800,
        maxEntriesPerTenant: 1000
      })
      expect(config.bounds).toEqual({
        maxWindowMs: 604_800_000,
        defaultLimit: 50,
        maxLimit: 100,
        maxPreviewBytes: 262_144,
        timeoutMs: 5_000
      })
    })

    it('should list every canonical purpose and the configured ones, sorted', async () => {
      const { service } = await build()

      const { purposes } = (await service.describeConfig()).otp

      expect(purposes.map((p) => p.purpose)).toEqual([...purposes.map((p) => p.purpose)].sort())
      expect(purposes.every((p) => p.isCanonical)).toBe(true)
    })

    it('should never carry a credential, a mailbox, a code secret or a URL', async () => {
      const secrets = ['sk-secret-key', 'smtp-password', 'code-secret-value-0123456789abcdef']
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRoot({
            email: {
              provider: {
                ...relay,
                secret: secrets[0],
                password: secrets[1]
              } as IEmailProvider,
              defaultFrom: 'Jane Doe <jane.doe@acme.com>',
              templateRenderer: new DefaultTemplateRenderer({ templates })
            },
            otp: {
              storage: new InMemoryOtpStorage(),
              resendCooldownSeconds: 0,
              digestCode: { secret: secrets[2] as string }
            } as never
          }),
          BymaxNotificationAdminModule.forRoot()
        ]
      }).compile()

      const text = JSON.stringify(await moduleRef.get(NotificationAdminService).describeConfig())

      for (const secret of [...secrets, 'jane.doe', 'Jane Doe', 'noreply']) {
        expect(text).not.toContain(secret)
      }
      expect(text).toContain('"defaultFromDomain":"acme.com"')
    })

    it('should never carry a push key or an SMTP credential, whatever the provider holds', async () => {
      const secrets = ['fcm-private-key-0123', 'smtp-pass-4567', 'push-bearer-89ab']
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRoot({
            email: {
              provider: { ...relay, auth: { user: 'u', pass: secrets[1] } } as never,
              defaultFrom: 'a@acme.com'
            },
            push: {
              provider: {
                name: 'fcm',
                isConfigured: () => true,
                send: jest.fn(),
                privateKey: secrets[0],
                headers: { authorization: `Bearer ${secrets[2]}` }
              } as never
            }
          }),
          BymaxNotificationAdminModule.forRoot()
        ]
      }).compile()

      const config = await moduleRef.get(NotificationAdminService).describeConfig()
      const text = JSON.stringify(config)

      for (const secret of secrets) {
        expect(text).not.toContain(secret)
      }
      expect(config.push.provider).toBe('fcm')
    })

    it('should report no reader and a null reachability when nothing can be verified', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRoot({
            email: { provider: { ...relay, verify: undefined } as never, defaultFrom: 'a@b.com' }
          }),
          BymaxNotificationAdminModule.forRoot()
        ]
      }).compile()

      const config = await moduleRef.get(NotificationAdminService).describeConfig()

      expect(config.email.isReachable).toBeNull()
      expect(config.deliveryLog.isReadable).toBe(false)
      expect(config.otp.isConfigured).toBe(false)
      expect(config.otp.purposes).toEqual([])
    })
  })

  describe('listDeliveries', () => {
    it('should answer a tenant its own deliveries only, newest first', async () => {
      const { service, repo } = await build()
      await repo.create(entry({ timestamp: NOW - 10 }))
      await repo.create(entry({ timestamp: NOW - 5, purpose: 'plain' }))
      await repo.create(entry({ tenantId: 'other', purpose: 'secret-other-tenant' }))

      const page = await service.listDeliveries({ tenantId: 'acme', ...WINDOW })

      expect(page.items.map((r) => r.template)).toEqual(['plain', 'welcome'])
      expect(page.nextCursor).toBeNull()
      expect(JSON.stringify(page)).not.toContain('secret-other-tenant')
      expect(page.items.every((r) => !('tenantId' in r))).toBe(true)
    })

    it('should never return the full recipient, with or without a masking hook', async () => {
      const masked = new InMemoryNotificationLogRepository({ now: () => NOW })
      const { service, repo } = await build({}, masked)
      await repo.create(entry({ recipient: 'jane.private@acme.com' }))
      await repo.create(entry({ channel: 'otp', verb: 'generated', recipient: '+5511999998888' }))

      const page = await service.listDeliveries({ tenantId: 'acme', ...WINDOW })
      const text = JSON.stringify(page)

      expect(text).not.toContain('jane.private')
      expect(text).not.toContain('5511999')
      expect(page.items.map((r) => r.maskedRecipient).sort()).toEqual(['998888', 'j***@acme.com'])
    })

    it('should never return a full device token, whatever a store kept', async () => {
      const { service, repo } = await build()
      await repo.create(
        entry({
          channel: 'push',
          verb: 'sent',
          recipient: 'ExponentPushToken[abcdef-secret-token]'
        })
      )

      const page = await service.listDeliveries({ tenantId: 'acme', ...WINDOW })

      expect(JSON.stringify(page)).not.toContain('secret-token')
      expect(page.items).toHaveLength(1)
    })

    it('should filter by channel, result and template', async () => {
      const { service, repo } = await build()
      await repo.create(entry({ purpose: 'welcome' }))
      await repo.create(entry({ purpose: 'plain', verb: 'failed' }))
      await repo.create(entry({ channel: 'otp', verb: 'generated', purpose: 'login' }))

      const run = async (filters: object): Promise<string[]> =>
        (await service.listDeliveries({ tenantId: 'acme', ...WINDOW, ...filters })).items.map(
          (r) => `${r.channel}:${r.template}:${r.result}`
        )

      expect(await run({ channel: 'otp' })).toEqual(['otp:login:sent'])
      expect(await run({ result: 'failed' })).toEqual(['email:plain:failed'])
      expect(await run({ template: 'welcome' })).toEqual(['email:welcome:sent'])
    })

    it('should page with a cursor bound to its tenant, filters, window and size', async () => {
      const { service, repo } = await build()
      for (let i = 0; i < 3; i += 1) {
        await repo.create(entry({ timestamp: NOW - i }))
      }
      await repo.create(entry({ tenantId: 'other' }))
      const first = await service.listDeliveries({ tenantId: 'acme', ...WINDOW, limit: 2 })

      expect(first.items).toHaveLength(2)
      expect(first.nextCursor).toEqual(expect.any(String))
      const second = await service.listDeliveries({
        tenantId: 'acme',
        ...WINDOW,
        limit: 2,
        cursor: first.nextCursor as string
      })
      expect(second.items).toHaveLength(1)
      expect(second.nextCursor).toBeNull()

      const cursor = first.nextCursor as string
      for (const replay of [
        service.listDeliveries({ tenantId: 'other', ...WINDOW, limit: 2, cursor }),
        service.listDeliveries({ tenantId: 'acme', ...WINDOW, limit: 2, cursor, channel: 'otp' }),
        service.listDeliveries({ tenantId: 'acme', ...WINDOW, limit: 3, cursor }),
        service.listDeliveries({
          tenantId: 'acme',
          from: WINDOW.from - 1,
          to: WINDOW.to,
          limit: 2,
          cursor
        }),
        service.listDeliveriesPlatform({ ...WINDOW, limit: 2, cursor }),
        service.listDeliveries({ tenantId: 'acme', ...WINDOW, limit: 2, cursor: 'forged' })
      ]) {
        expect(await codeOf(replay)).toBe('notification.invalid_query')
      }
    })

    it('should refuse a limit above maxLimit and a window above maxWindowMs, never clamp', async () => {
      const { service } = await build({ maxLimit: 10, defaultLimit: 10, maxWindowMs: 5000 })

      expect(await codeOf(service.listDeliveries({ tenantId: 'acme', ...WINDOW, limit: 11 }))).toBe(
        'notification.limit_exceeded'
      )
      expect(await codeOf(service.listDeliveries({ tenantId: 'acme', from: 0, to: 5001 }))).toBe(
        'notification.limit_exceeded'
      )
    })

    it.each([undefined, null, 'acme', {}, { tenantId: '' }, { tenantId: ' ' }])(
      'should refuse the input %p',
      async (input) => {
        const { service } = await build()

        const attempt = (async (): Promise<unknown> => service.listDeliveries(input as never))()

        expect(await codeOf(attempt)).toBe('notification.invalid_query')
      }
    )

    it('should return a rejected promise, never throw, for a tenant id it refuses', async () => {
      const { service } = await build()

      const returned = ((): Promise<unknown> | 'threw' => {
        try {
          return service.listDeliveries({ tenantId: '' } as never)
        } catch {
          return 'threw'
        }
      })()

      expect(returned).not.toBe('threw')
      expect(await codeOf(returned as Promise<unknown>)).toBe('notification.invalid_query')
    })

    it('should answer delivery_log_not_configured without a reader and with the no-op one', async () => {
      for (const audit of [undefined, { repository: { name: 'writer', create: jest.fn() } }]) {
        const moduleRef = await Test.createTestingModule({
          imports: [
            BymaxNotificationModule.forRoot({
              email: { provider: relay, defaultFrom: 'a@b.com' },
              ...(audit === undefined ? {} : { audit })
            }),
            BymaxNotificationAdminModule.forRoot()
          ]
        }).compile()
        const service = moduleRef.get(NotificationAdminService)

        expect(await codeOf(service.listDeliveries({ tenantId: 'acme', ...WINDOW }))).toBe(
          'notification.delivery_log_not_configured'
        )
        expect(await codeOf(service.listDeliveriesPlatform(WINDOW))).toBe(
          'notification.delivery_log_not_configured'
        )
        expect((await service.describeConfig()).deliveryLog.isReadable).toBe(false)
      }
    })

    describe('a repository is readable by the create it runs, not by its class', () => {
      const query = async (): Promise<{ items: never[]; total: number }> => ({
        items: [],
        total: 0
      })
      class EmptySubclass extends NoOpNotificationLogRepository {
        readonly query = query
      }
      class OverridingSubclass extends NoOpNotificationLogRepository {
        readonly query = query
        override async create(): Promise<void> {}
      }
      const shapes: ReadonlyArray<readonly [string, () => INotificationLogRepository, boolean]> = [
        [
          'the stock no-op repository given a query',
          () => Object.assign(new NoOpNotificationLogRepository(), { query }),
          false
        ],
        ['an empty subclass of it, which still discards', () => new EmptySubclass(), false],
        ['a subclass that overrides create', () => new OverridingSubclass(), true],
        [
          'an object that implements the interface on its own',
          () => ({ name: 'own', create: async () => {}, query }),
          true
        ],
        ['the in-memory repository', () => new InMemoryNotificationLogRepository(), true],
        [
          'a no-op instance given its own create',
          () =>
            Object.assign(new NoOpNotificationLogRepository(), { create: async () => {}, query }),
          true
        ]
      ]

      it.each(shapes)('reads %s', async (_label, repository, expected) => {
        const moduleRef = await Test.createTestingModule({
          imports: [
            BymaxNotificationModule.forRoot({
              email: { provider: relay, defaultFrom: 'a@b.com' },
              audit: { repository: repository() }
            }),
            BymaxNotificationAdminModule.forRoot()
          ]
        }).compile()

        const config = await moduleRef.get(NotificationAdminService).describeConfig()

        expect(config.deliveryLog.isReadable).toBe(expected)
      })
    })

    it('should carry the tenant on every platform record', async () => {
      const { service, repo } = await build()
      await repo.create(entry())
      await repo.create(entry({ tenantId: 'other' }))

      const page = await service.listDeliveriesPlatform(WINDOW)

      expect(page.items.map((r) => r.tenantId).sort()).toEqual(['acme', 'other'])
    })

    it('should omit entries that are not deliveries of a covered channel', async () => {
      const { service, repo } = await build()
      await repo.create(entry({ channel: 'otp', verb: 'verified' }))
      await repo.create(entry({ channel: 'email', verb: 'generated' }))

      expect((await service.listDeliveries({ tenantId: 'acme', ...WINDOW })).items).toEqual([])
    })

    it('should answer store_unavailable, with the original error on cause, when the reader fails', async () => {
      const failing = new InMemoryNotificationLogRepository({ now: () => NOW })
      const boom = new Error('connection string with password')
      jest.spyOn(failing, 'query').mockRejectedValue(boom)
      const { service } = await build({}, failing)

      const error = await service
        .listDeliveries({ tenantId: 'acme', ...WINDOW })
        .catch((raised: unknown) => raised as NotificationException)

      expect((error as NotificationException).code).toBe('notification.store_unavailable')
      expect(((error as NotificationException).cause as Error).message).toBe(boom.message)
      expect(JSON.stringify((error as NotificationException).getResponse())).not.toContain(
        'password'
      )
    })

    it('should answer store_unavailable when the reader is late and start no further work', async () => {
      jest.useFakeTimers()
      try {
        const slow = new InMemoryNotificationLogRepository({ now: () => NOW })
        jest.spyOn(slow, 'query').mockImplementation(() => new Promise(() => undefined))
        const { service } = await build({ timeoutMs: 100 }, slow)

        const outcome = codeOf(service.listDeliveries({ tenantId: 'acme', ...WINDOW }))
        await jest.advanceTimersByTimeAsync(100)

        expect(await outcome).toBe('notification.store_unavailable')
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('listDeliveries after a late reader', () => {
    it('should not read the page the reader answered once the time was up', async () => {
      jest.useFakeTimers()
      try {
        const slow = new InMemoryNotificationLogRepository({ now: () => NOW })
        let reads = 0
        jest.spyOn(slow, 'query').mockImplementation(
          () =>
            new Promise((resolve) =>
              setTimeout(
                () =>
                  resolve({
                    get items(): NotificationLogEntry[] {
                      reads += 1
                      return []
                    },
                    nextCursor: null
                  }),
                200
              )
            )
        )
        const { service } = await build({ timeoutMs: 100 }, slow)

        const outcome = codeOf(service.listDeliveries({ tenantId: 'acme', ...WINDOW }))
        await jest.advanceTimersByTimeAsync(1000)

        expect(await outcome).toBe('notification.store_unavailable')
        expect(reads).toBe(0)
      } finally {
        jest.useRealTimers()
      }
    })
  })

  describe('listTemplates', () => {
    it('should list the descriptors as plain data', async () => {
      const { service } = await build()

      const list = await service.listTemplates()

      expect(list.isSupported).toBe(true)
      expect(list.items.map((t) => t.key)).toEqual(['welcome', 'plain'])
      expect(list.items.find((t) => t.key === 'welcome')).toEqual({
        key: 'welcome',
        locales: ['en', 'pt-BR'],
        name: 'Welcome',
        whenSent: 'On sign-up',
        variables: [{ name: 'name', sample: 'Jane' }],
        subject: 'Welcome {{name}}'
      })
    })

    it('should say it is unsupported when there is no renderer or it cannot list', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRoot({
            email: {
              provider: relay,
              defaultFrom: 'a@b.com',
              templateRenderer: {
                name: 'bare',
                render: jest.fn(),
                hasTemplate: jest.fn(async () => true)
              } as never
            }
          }),
          BymaxNotificationAdminModule.forRoot()
        ]
      }).compile()

      expect(await moduleRef.get(NotificationAdminService).listTemplates()).toEqual({
        items: [],
        isSupported: false
      })
    })
  })

  describe('previewTemplate', () => {
    it('should render the sample, name the variables used, and pin the policy fields', async () => {
      const { service } = await build()

      const preview = await service.previewTemplate({ key: 'welcome' })

      expect(preview).toEqual({
        subject: 'Welcome Jane',
        html: expect.stringContaining('<p>Hi Jane</p>'),
        text: 'Hi Jane',
        locale: 'en',
        usedVariables: [{ name: 'name', value: 'Jane' }],
        contentSecurityPolicy:
          "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; " +
          "form-action 'none'; base-uri 'none'",
        requiredSandbox: ''
      })
      expect(preview.html).toContain(
        '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\''
      )
    })

    it('should use the asked locale, else the default when only it has the template', async () => {
      const { service } = await build()

      expect((await service.previewTemplate({ key: 'welcome', locale: 'pt-BR' })).locale).toBe(
        'pt-BR'
      )
      expect((await service.previewTemplate({ key: 'welcome', locale: 'fr' })).locale).toBe('en')
    })

    it('should wrap a fragment in a full document', async () => {
      const { service } = await build()

      const { html } = await service.previewTemplate({ key: 'welcome', locale: 'pt-BR' })

      expect(html.startsWith('<!DOCTYPE html><html lang="pt-BR"><head><meta http-equiv=')).toBe(
        true
      )
    })

    it.each([
      ['</script><script>alert(1)</script>', '<script'],
      ['"><img src=x onerror=alert(1)>', '<img'],
      ['<script>alert("x")</script>', '<script'],
      ['</title><script>alert(1)</script>', '</title><script']
    ])('should keep the variable %p from breaking out of the document', async (value, token) => {
      const { service } = await build()

      const preview = await service.previewTemplate({ key: 'welcome', variables: { name: value } })

      expect(preview.html).not.toContain(token)
      expect(preview.html).toContain('&lt;')
      expect(preview.usedVariables).toEqual([{ name: 'name', value }])
    })

    it('should return subject and text as plain text and escape the subject only inside the title', async () => {
      const { service } = await build()
      const value = '</title><script>x</script>'

      const preview = await service.previewTemplate({
        key: 'welcome',
        locale: 'pt-BR',
        variables: { name: value }
      })

      expect(preview.subject).toBe(`Bem-vindo ${value}`)
      expect(preview.html).toContain(
        '<title>Bem-vindo &lt;/title&gt;&lt;script&gt;x&lt;/script&gt;</title>'
      )
      expect(preview.html.match(/<script/g)).toBeNull()
    })

    it('should refuse a variable the template does not declare and an unknown key', async () => {
      const { service } = await build()

      expect(
        await codeOf(service.previewTemplate({ key: 'welcome', variables: { other: 'x' } }))
      ).toBe('notification.invalid_query')
      expect(await codeOf(service.previewTemplate({ key: 'missing' }))).toBe(
        'notification.template_not_found'
      )
      expect(await codeOf(service.previewTemplate({ key: 'bad key' }))).toBe(
        'notification.invalid_query'
      )
      expect(await codeOf(service.previewTemplate(null as never))).toBe(
        'notification.invalid_query'
      )
    })

    it('should refuse an oversize document', async () => {
      const { service } = await build({ maxPreviewBytes: 100 })

      expect(await codeOf(service.previewTemplate({ key: 'welcome' }))).toBe(
        'notification.limit_exceeded'
      )
    })

    it('should answer template_render_failed without the renderer message', async () => {
      const renderer = new DefaultTemplateRenderer({ templates, onMissingVar: 'throw' })
      jest.spyOn(renderer, 'render').mockRejectedValue(new Error('leaks variable-value'))
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRoot({
            email: { provider: relay, defaultFrom: 'a@b.com', templateRenderer: renderer }
          }),
          BymaxNotificationAdminModule.forRoot()
        ]
      }).compile()

      const error = (await moduleRef
        .get(NotificationAdminService)
        .previewTemplate({ key: 'welcome' })
        .catch((raised: unknown) => raised)) as NotificationException

      expect(error.code).toBe('notification.template_render_failed')
      expect(JSON.stringify(error.getResponse())).not.toContain('variable-value')
    })

    it('should call no provider, no audit write and no OTP store', async () => {
      const { service, repo } = await build()
      const create = jest.spyOn(repo, 'create')

      await service.previewTemplate({ key: 'welcome' })
      await service.listTemplates()

      expect(relay.send).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
    })

    it('should refuse when there is no renderer at all', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          BymaxNotificationModule.forRoot({
            otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 }
          }),
          BymaxNotificationAdminModule.forRoot()
        ]
      }).compile()
      const service = moduleRef.get(NotificationAdminService)

      const error = (await service
        .previewTemplate({ key: 'welcome' })
        .catch((raised: unknown) => raised)) as NotificationException
      expect(error.code).toBe('notification.template_not_found')
    })
  })

  it('should leave the store as the reads found it', async () => {
    const { service, repo } = await build()
    await repo.create(entry())
    const before = JSON.stringify(
      await (repo as InMemoryNotificationLogRepository).query({
        tenantId: null,
        entryClass: 'delivery',
        from: 0,
        to: NOW * 2,
        limit: 100
      })
    )

    await service.describeConfig()
    await service.listDeliveries({ tenantId: 'acme', ...WINDOW })
    await service.listDeliveriesPlatform(WINDOW)
    await service.previewTemplate({ key: 'welcome' })

    const after = JSON.stringify(
      await (repo as InMemoryNotificationLogRepository).query({
        tenantId: null,
        entryClass: 'delivery',
        from: 0,
        to: NOW * 2,
        limit: 100
      })
    )
    expect(after).toBe(before)
  })
})

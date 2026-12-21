/**
 * @fileoverview Holds the module to wiring the label sets through both registration forms: a real
 * template send and a real code leave their `template` and `purpose` labels on a real registry, the
 * `templates` option is the only source of template keys, the renderer is never asked, and a
 * bad option is refused at registration.
 * @layer observability
 */

import type { DynamicModule } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Registry } from '@prometheus-io/client'

import { BymaxNotificationModule } from '../server/bymax-notification.module'
import type { IEmailProvider } from '../server/interfaces/email-provider.interface'
import type { IEmailTemplateRenderer } from '../server/interfaces/email-template-renderer.interface'
import { InMemoryOtpStorage } from '../server/providers/in-memory-otp.storage'
import { EmailService } from '../server/services/email.service'
import { OtpService } from '../server/services/otp.service'

import { NOTIFICATION_METRIC_NAMES } from './constants'
import { NotificationMetrics } from './notification-metrics'
import { NotificationObservabilityModule } from './notification-observability.module'
import type { NotificationObservabilityOptions } from './notification-observability.module'

const relay: IEmailProvider = {
  name: 'relay',
  isConfigured: (): boolean => true,
  send: async () => ({ messageId: 'm1' })
}

const listTemplates = jest.fn(async () => {
  throw new Error('listing failed')
})

const renderer = (listing: boolean): IEmailTemplateRenderer =>
  ({
    name: 'stub',
    hasTemplate: async () => true,
    render: async () => ({ subject: 'Hi', html: '<p>Hi</p>', text: 'Hi' }),
    ...(listing ? { listTemplates } : {})
  }) as never

const channels = (listing: boolean): Record<string, unknown> => ({
  email: { provider: relay, defaultFrom: 'noreply@acme.com', templateRenderer: renderer(listing) },
  otp: {
    storage: new InMemoryOtpStorage(),
    resendCooldownSeconds: 0,
    perPurpose: {
      tenant_login: {
        length: 6,
        codeType: 'numeric',
        ttlSeconds: 300,
        maxAttempts: 5,
        resendCooldownSeconds: 0
      }
    }
  }
})

const FORMS: ReadonlyArray<{
  readonly form: string
  readonly register: (options: Record<string, unknown>) => DynamicModule
}> = [
  { form: 'forRoot', register: (options) => BymaxNotificationModule.forRoot(options as never) },
  {
    form: 'forRootAsync',
    register: (options) =>
      BymaxNotificationModule.forRootAsync({ useFactory: () => options as never })
  }
]

async function sample(registry: Registry, series: string): Promise<number | undefined> {
  const line = (await registry.metrics()).split('\n').find((text) => text.startsWith(`${series} `))
  return line === undefined ? undefined : Number(line.slice(series.length + 1))
}

async function sendAs(
  register: (options: Record<string, unknown>) => DynamicModule,
  listing: boolean,
  observability: NotificationObservabilityOptions,
  template: string
): Promise<Registry> {
  const moduleRef = await Test.createTestingModule({
    imports: [register(channels(listing)), NotificationObservabilityModule.register(observability)]
  }).compile()
  const registry = new Registry()
  moduleRef.get(NotificationMetrics).registerMetrics(registry)
  await moduleRef
    .get(EmailService)
    .sendTemplate({ tenantId: 'acme', to: 'jane@acme.com', template, data: {} })
  await moduleRef.close()
  return registry
}

const messages = (template: string): string =>
  `${NOTIFICATION_METRIC_NAMES.messages}{channel="email",outcome="sent",template="${template}"}`

describe.each(FORMS)('NotificationObservabilityModule labels with $form', ({ register }) => {
  it('should label a template send with a key the host named', async () => {
    const registry = await sendAs(register, false, { templates: ['welcome'] }, 'welcome')

    expect(await sample(registry, messages('welcome'))).toBe(1)
    expect(await sample(registry, messages('other'))).toBe(0)
  })

  it('should label a template the host did not name as other', async () => {
    const registry = await sendAs(register, false, { templates: ['welcome'] }, 'jane-secret')

    expect(await sample(registry, messages('other'))).toBe(1)
    expect(await sample(registry, messages('jane-secret'))).toBeUndefined()
  })

  it('should start, never ask the renderer and label everything other with no option', async () => {
    listTemplates.mockClear()

    const registry = await sendAs(register, true, {}, 'welcome')

    expect(listTemplates).not.toHaveBeenCalled()
    expect(await sample(registry, messages('other'))).toBe(1)
    expect(await sample(registry, messages('welcome'))).toBeUndefined()
  })

  it('should not ask a renderer that lists, rejects and is given the option', async () => {
    listTemplates.mockClear()

    const registry = await sendAs(register, true, { templates: ['welcome'] }, 'welcome')

    expect(listTemplates).not.toHaveBeenCalled()
    expect(await sample(registry, messages('welcome'))).toBe(1)
  })

  it('should label a code with the canonical purpose and with a perPurpose key', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [register(channels(false)), NotificationObservabilityModule.register()]
    }).compile()
    const registry = new Registry()
    moduleRef.get(NotificationMetrics).registerMetrics(registry)
    const otp = moduleRef.get(OtpService)

    await otp.generate({
      tenantId: 'acme',
      recipient: 'jane@acme.com',
      purpose: 'tenant_login',
      deliverVia: 'manual'
    })
    await otp.generate({
      tenantId: 'acme',
      recipient: 'jane@acme.com',
      purpose: 'password_reset',
      deliverVia: 'manual'
    })

    const otpName = NOTIFICATION_METRIC_NAMES.otp
    expect(await sample(registry, `${otpName}{event="issued",purpose="tenant_login"}`)).toBe(1)
    expect(await sample(registry, `${otpName}{event="issued",purpose="password_reset"}`)).toBe(1)
    await moduleRef.close()
  })
})

describe('NotificationObservabilityModule.register templates option', () => {
  it.each([
    ['not an array', 'welcome'],
    ['an invalid key', ['Not Valid']],
    ['a duplicate key', ['a', 'a']],
    ['more than 100 keys', Array.from({ length: 101 }, (_v, i) => `t${i}`)]
  ])('should refuse %s at registration', (_name, templates) => {
    expect(() =>
      NotificationObservabilityModule.register({ templates: templates as never })
    ).toThrow(
      'NotificationObservabilityModule: templates must be an array of at most 100 distinct keys'
    )
  })
})

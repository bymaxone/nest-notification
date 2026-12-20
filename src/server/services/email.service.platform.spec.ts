/**
 * @fileoverview Holds `EmailService.sendPlatformTemplate` to its contract: the platform's own mail
 * is rendered and sent with no tenant, audited under a null tenant, never taken for a tenant's; and
 * the public `send` and `sendTemplate` keep refusing a null tenant.
 * @layer domain
 */

import {
  baseInput,
  makeAudit,
  makeOptions,
  makeProvider,
  makeRenderer
} from './__tests__/email-service.fixtures'
import { EmailService } from './email.service'

const INPUT = { to: 'jane@acme.com', template: 'welcome', data: {} } as const

function build(): {
  service: EmailService
  provider: ReturnType<typeof makeProvider>
  audit: ReturnType<typeof makeAudit>
} {
  const provider = makeProvider()
  const audit = makeAudit()
  return {
    service: new EmailService(makeOptions(), provider, makeRenderer(), audit),
    provider,
    audit
  }
}

describe('EmailService.sendPlatformTemplate', () => {
  it('should send the mail and audit it under a null tenant', async () => {
    const { service, provider, audit } = build()

    await service.sendPlatformTemplate(INPUT)

    expect(provider.send).toHaveBeenCalledTimes(1)
    expect(audit.create).toHaveBeenCalledTimes(1)
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: null, channel: 'email', verb: 'sent' })
    )
  })

  it('should name EmailService when the realm is refused', async () => {
    const { service } = build()
    Object.defineProperty(Object.prototype, 'zzPlatformPlant', { value: 1, configurable: true })
    const answer = service.sendPlatformTemplate(INPUT)
    Reflect.deleteProperty(Object.prototype, 'zzPlatformPlant')

    const reason = await answer.then(
      () => 'resolved',
      (error: { getResponse: () => { error: { message: string } } }) =>
        error.getResponse().error.message
    )

    expect(reason).toContain('[EmailService]')
  })

  it('should audit a failed send under a null tenant too', async () => {
    const { service, provider, audit } = build()
    provider.send.mockRejectedValueOnce(new Error('relay down'))

    await expect(service.sendPlatformTemplate(INPUT)).rejects.toBeDefined()

    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: null, verb: 'failed' })
    )
  })

  it.each([
    ['a tenant id', { tenantId: 'tenant-zz' }],
    ['an empty tenant id', { tenantId: '' }],
    ['a preference', { preference: { category: 'marketing' } }]
  ])('should ignore %s a JavaScript caller adds to the input', async (_label, extra) => {
    const { service, audit } = build()

    await service.sendPlatformTemplate({ ...INPUT, ...extra } as typeof INPUT)

    expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ tenantId: null }))
    expect(JSON.stringify(audit.create.mock.calls)).not.toContain('tenant-zz')
  })

  it('should refuse an input that is not an object, sending and writing nothing', async () => {
    const { service, provider, audit } = build()

    await expect(
      service.sendPlatformTemplate(null as unknown as typeof INPUT)
    ).rejects.toBeDefined()

    expect(provider.send).not.toHaveBeenCalled()
    expect(audit.create).not.toHaveBeenCalled()
  })
})

describe('EmailService, a null tenant on the public sends', () => {
  it.each([
    ['send', (s: EmailService) => s.send({ ...baseInput, tenantId: null as unknown as string })],
    [
      'sendTemplate',
      (s: EmailService) => s.sendTemplate({ ...INPUT, tenantId: null as unknown as string })
    ]
  ])('should still refuse it on %s, before the provider or the audit sink', async (_name, call) => {
    const { service, provider, audit } = build()

    await expect(call(service)).rejects.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })

    expect(provider.send).not.toHaveBeenCalled()
    expect(audit.create).not.toHaveBeenCalled()
  })
})

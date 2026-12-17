/**
 * @fileoverview Holds `EmailService.sendTemplate` to the two marks a test send carries: a subject
 * prefix applied once after the render, and an audit mark that only `{ isTest: true }` may fill.
 * A refusal comes before the renderer, the provider and the audit sink, and names the field only.
 * @layer domain
 */

import {
  makeAudit,
  makeOptions,
  makeProvider,
  makeRenderer
} from './__tests__/email-service.fixtures'
import { EmailService } from './email.service'
import type { EmailSendTemplateInput } from './email-inputs'

const input = (extra: Record<string, unknown> = {}): EmailSendTemplateInput =>
  ({
    tenantId: 'acme',
    to: 'jane@acme.com',
    template: 'welcome',
    data: {},
    userId: 'admin_1',
    ...extra
  }) as EmailSendTemplateInput

const build = () => {
  const provider = makeProvider()
  const renderer = makeRenderer()
  const audit = makeAudit()
  return {
    provider,
    renderer,
    audit,
    service: new EmailService(makeOptions(), provider, renderer, audit)
  }
}

describe('EmailService.sendTemplate marks', () => {
  describe('subjectPrefix', () => {
    it('should put the prefix before the rendered subject, once', async () => {
      const { service, provider } = build()

      await service.sendTemplate(input({ subjectPrefix: '[TEST] ' }))

      expect(provider.send).toHaveBeenCalledWith(expect.objectContaining({ subject: '[TEST] Hi' }))
    })

    it('should add one more prefix to a rendered subject that already starts with it', async () => {
      const { service, provider, renderer } = build()
      renderer.render.mockResolvedValue({ subject: '[TEST] Hi', html: '<p>Hi</p>' })

      await service.sendTemplate(input({ subjectPrefix: '[TEST] ' }))

      expect(provider.send).toHaveBeenCalledWith(
        expect.objectContaining({ subject: '[TEST] [TEST] Hi' })
      )
    })

    it('should hand the provider the whole prefixed subject, never a cut one', async () => {
      const { service, provider, renderer } = build()
      const long = 'x'.repeat(2000)
      renderer.render.mockResolvedValue({ subject: long, html: '<p>Hi</p>' })

      await service.sendTemplate(input({ subjectPrefix: '[TEST] ' }))

      expect(provider.send).toHaveBeenCalledWith(
        expect.objectContaining({ subject: `[TEST] ${long}` })
      )
    })

    it('should leave the subject alone when no prefix is given', async () => {
      const { service, provider } = build()

      await service.sendTemplate(input())

      expect(provider.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Hi' }))
    })

    it('should accept a prefix of exactly 32 characters', async () => {
      const { service, provider } = build()
      const prefix = 'p'.repeat(32)

      await service.sendTemplate(input({ subjectPrefix: prefix }))

      expect(provider.send).toHaveBeenCalledWith(
        expect.objectContaining({ subject: `${prefix}Hi` })
      )
    })

    it.each<[string, unknown]>([
      ['33 characters', 'p'.repeat(33)],
      ['an empty string', ''],
      ['a number', 7],
      ['null', null],
      ['a CR', 'a\rb'],
      ['an LF', 'a\nb'],
      ['a NUL', 'a\u0000b'],
      ['a bell', 'a\u0007b'],
      ['a DEL', 'a\u007fb'],
      ['a C1 control', 'a\u0085b']
    ])('should refuse a prefix that is %s, before anything runs', async (_label, prefix) => {
      const { service, provider, renderer, audit } = build()

      await expect(service.sendTemplate(input({ subjectPrefix: prefix }))).rejects.toMatchObject({
        code: 'notification.invalid_query',
        response: { error: expect.objectContaining({ details: { field: 'subjectPrefix' } }) }
      })
      expect(renderer.render).not.toHaveBeenCalled()
      expect(provider.send).not.toHaveBeenCalled()
      expect(audit.create).not.toHaveBeenCalled()
    })
  })

  describe('auditMetadata', () => {
    it('should record { isTest: true } on the sent entry', async () => {
      const { service, audit } = build()

      await service.sendTemplate(input({ auditMetadata: { isTest: true } }))

      expect(audit.create).toHaveBeenCalledTimes(1)
      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'sent', userId: 'admin_1', metadata: { isTest: true } })
      )
    })

    it('should record it on the failed entry too', async () => {
      const { service, audit, provider } = build()
      provider.send.mockRejectedValue(new Error('relay down'))

      await expect(
        service.sendTemplate(input({ auditMetadata: { isTest: true } }))
      ).rejects.toMatchObject({ code: 'notification.email_send_failed' })

      expect(audit.create).toHaveBeenCalledTimes(1)
      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'failed', metadata: { isTest: true } })
      )
    })

    it('should record it on the failed entry of a send that withholds the provider text', async () => {
      const { service, audit, provider } = build()
      provider.send.mockRejectedValue(new Error('relay down'))

      await expect(
        service.sendTemplate(input({ auditMetadata: { isTest: true }, publishProviderText: false }))
      ).rejects.toMatchObject({ code: 'notification.email_send_failed' })

      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'failed', metadata: { isTest: true } })
      )
    })

    it('should write no metadata key when none is given', async () => {
      const { service, audit } = build()

      await service.sendTemplate(input())

      expect(audit.create.mock.calls[0]?.[0]).not.toHaveProperty('metadata')
    })

    it.each<[string, unknown]>([
      ['false', { isTest: false }],
      ['a string', { isTest: 'true' }],
      ['an extra key', { isTest: true, extra: 1 }],
      ['empty', {}],
      ['another key only', { other: true }],
      ['null', null],
      ['an array', [{ isTest: true }]],
      ['a string value', 'isTest'],
      ['a symbol key', { isTest: true, [Symbol('x')]: 1 }]
    ])('should refuse a mark that is %s, before anything runs', async (_label, mark) => {
      const { service, provider, renderer, audit } = build()

      await expect(service.sendTemplate(input({ auditMetadata: mark }))).rejects.toMatchObject({
        code: 'notification.invalid_query',
        response: { error: expect.objectContaining({ details: { field: 'auditMetadata' } }) }
      })
      expect(renderer.render).not.toHaveBeenCalled()
      expect(provider.send).not.toHaveBeenCalled()
      expect(audit.create).not.toHaveBeenCalled()
    })

    it('should copy the mark, so a later change by the caller does not reach the entry', async () => {
      const { service, audit } = build()
      const mark = { isTest: true as const }

      await service.sendTemplate(input({ auditMetadata: mark }))

      expect(audit.create.mock.calls[0]?.[0].metadata).not.toBe(mark)
    })
  })
})

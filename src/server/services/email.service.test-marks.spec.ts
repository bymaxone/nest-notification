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
import { resolveOptions } from '../config/resolved-options'
import { InMemoryNotificationPreferenceStore } from '../preferences/in-memory-preference.store'
import { NotificationPreferencesService } from '../preferences/notification-preferences.service'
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

const base = () => ({
  tenantId: 'acme',
  to: 'jane@acme.com',
  subject: 'S',
  html: '<p>B</p>'
})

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

    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['a number', 42],
      ['null', null]
    ])(
      'should not turn a subject that is %s into text when no prefix is given',
      async (_name, subject) => {
        const { service, provider, renderer } = build()
        renderer.render.mockResolvedValue({ subject, html: '<p>Hi</p>' } as never)

        await service.sendTemplate(input()).catch(() => undefined)

        for (const [options] of provider.send.mock.calls) {
          expect(options.subject).not.toBe(String(subject))
        }
      }
    )

    it.each<[string, unknown]>([
      ['undefined', undefined],
      ['a number', 42],
      ['null', null]
    ])(
      'should refuse a subject that is %s when a prefix is given, before anything is sent',
      async (_name, subject) => {
        const { service, provider, renderer, audit } = build()
        renderer.render.mockResolvedValue({ subject, html: '<p>Hi</p>' } as never)

        const refused = service.sendTemplate(input({ subjectPrefix: '[TEST] ' }))

        await expect(refused).rejects.toMatchObject({
          code: 'notification.template_render_failed',
          response: { error: expect.objectContaining({ details: { template: 'welcome' } }) }
        })
        expect(provider.send).not.toHaveBeenCalled()
        expect(audit.create).not.toHaveBeenCalled()
      }
    )

    it.each<[string, string]>([
      ['the first character after the C1 controls', '\u00a0'],
      ['a letter with an accent', 'caf\u00e9 '],
      ['a character after the separators', '\u202a']
    ])('should accept a prefix with %s', async (_label, prefix) => {
      const { service, provider } = build()

      await service.sendTemplate(input({ subjectPrefix: prefix }))

      expect(provider.send).toHaveBeenCalledWith(
        expect.objectContaining({ subject: `${prefix}Hi` })
      )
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
      ['a C1 control', 'a\u0085b'],
      ['the last C1 control', 'a\u009fb'],
      ['a line separator', 'a\u2028b'],
      ['a paragraph separator', 'a\u2029b']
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

  describe('beforeDispatch', () => {
    it('should be called once, after the render and before the provider', async () => {
      const { service, provider, renderer } = build()
      const seen: string[] = []
      renderer.render.mockImplementation(async () => {
        seen.push('render')
        return { subject: 'Hi', html: '<p>Hi</p>' }
      })
      provider.send.mockImplementation(async () => {
        seen.push('send')
        return { messageId: 'm1' }
      })

      await service.sendTemplate(input({ beforeDispatch: () => seen.push('gate') }))

      expect(seen).toEqual(['render', 'gate', 'send'])
    })

    it('should stop a send whose hook throws, with nothing handed to the provider or the audit', async () => {
      const { service, provider, audit } = build()
      const refusal = new Error('closed')

      await expect(
        service.sendTemplate(
          input({
            beforeDispatch: () => {
              throw refusal
            }
          })
        )
      ).rejects.toBeDefined()
      expect(provider.send).not.toHaveBeenCalled()
      expect(audit.create).not.toHaveBeenCalled()
    })

    it.each<[string, unknown]>([
      ['a string', 'now'],
      ['null', null],
      ['an object', {}]
    ])('should refuse a hook that is %s, before anything runs', async (_label, hook) => {
      const { service, provider, renderer } = build()

      await expect(service.sendTemplate(input({ beforeDispatch: hook }))).rejects.toMatchObject({
        code: 'notification.invalid_query',
        response: { error: expect.objectContaining({ details: { field: 'beforeDispatch' } }) }
      })
      expect(renderer.render).not.toHaveBeenCalled()
      expect(provider.send).not.toHaveBeenCalled()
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

    it('should record the mark it checked, not what the caller does to the object after', async () => {
      const { service, audit, renderer } = build()
      const mark: Record<string, unknown> = { isTest: true }
      renderer.render.mockImplementation(async () => {
        mark.body = 'planted'
        return { subject: 'Hi', html: '<p>Hi</p>' }
      })

      await service.sendTemplate(input({ auditMetadata: mark }))

      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'sent', metadata: { isTest: true } })
      )
    })

    it('should record the mark it checked on a raw send too', async () => {
      const { service, audit, provider } = build()
      const mark: Record<string, unknown> = { isTest: true }
      provider.send.mockImplementation(async () => {
        mark.body = 'planted'
        return { messageId: 'm1' }
      })

      await service.send({
        tenantId: 'acme',
        to: 'jane@acme.com',
        subject: 'S',
        html: '<p>B</p>',
        userId: 'admin_1',
        auditMetadata: mark as never
      })

      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'sent', metadata: { isTest: true } })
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

    it('should hold a caller-rendered send to the same mark, before the provider', async () => {
      const { service, provider, audit } = build()

      await expect(
        service.send({
          tenantId: 'acme',
          to: 'jane@acme.com',
          subject: 'Hi',
          html: '<p>Hi</p>',
          auditMetadata: { isTest: false }
        } as never)
      ).rejects.toMatchObject({
        code: 'notification.invalid_query',
        response: { error: expect.objectContaining({ details: { field: 'auditMetadata' } }) }
      })
      expect(provider.send).not.toHaveBeenCalled()
      expect(audit.create).not.toHaveBeenCalled()
    })

    it('should record the mark of a caller-rendered send that carries it', async () => {
      const { service, audit } = build()

      await service.send({
        tenantId: 'acme',
        to: 'jane@acme.com',
        subject: 'Hi',
        html: '<p>Hi</p>',
        auditMetadata: { isTest: true }
      })

      expect(audit.create.mock.calls[0]?.[0].metadata).toEqual({ isTest: true })
    })

    it('should copy the mark, so a later change by the caller does not reach the entry', async () => {
      const { service, audit } = build()
      const mark = { isTest: true as const }

      await service.sendTemplate(input({ auditMetadata: mark }))

      expect(audit.create.mock.calls[0]?.[0].metadata).not.toBe(mark)
    })
  })

  describe('the purpose of a template send entry', () => {
    it('should be the template key on the sent entry', async () => {
      const { service, audit } = build()

      await service.sendTemplate(input())

      expect(audit.create).toHaveBeenCalledWith(
        expect.objectContaining({ verb: 'sent', purpose: 'welcome' })
      )
    })

    it('should be the template key on the failed entry, whether or not provider text is withheld', async () => {
      const { service, audit, provider } = build()
      provider.send.mockRejectedValue(new Error('relay down'))

      await expect(service.sendTemplate(input())).rejects.toBeDefined()
      await expect(
        service.sendTemplate(input({ publishProviderText: false }))
      ).rejects.toBeDefined()

      expect(audit.create.mock.calls.map(([entry]) => [entry.verb, entry.purpose])).toStrictEqual([
        ['failed', 'welcome'],
        ['failed', 'welcome']
      ])
    })

    it('should not be set on an entry of a send the caller rendered', async () => {
      const { service, audit } = build()

      await service.send({ tenantId: 'acme', to: 'jane@acme.com', subject: 'S', html: '<p>B</p>' })

      expect(audit.create.mock.calls[0]?.[0]).not.toHaveProperty('purpose')
    })

    it('should be a purpose the caller of send named, when it names one', async () => {
      const { service, audit } = build()

      await service.send({
        tenantId: 'acme',
        to: 'jane@acme.com',
        subject: 'S',
        html: '<p>B</p>',
        auditPurpose: 'otp_login'
      })

      expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'otp_login' }))
    })

    it('should accept a purpose of the longest length', async () => {
      const { service, audit } = build()
      const longest = 'a'.repeat(64)

      await service.send({ ...base(), auditPurpose: longest })

      expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ purpose: longest }))
    })

    it.each<[string, unknown]>([
      ['longer than 64 characters', 'a'.repeat(65)],
      ['empty', ''],
      ['not a string', 42],
      ['null', null],
      ['a dot', 'otp.login'],
      ['a space', 'otp login'],
      ['a line break', 'otp\nlogin'],
      ['a glob character', 'otp*']
    ])(
      'should refuse a purpose of a caller-rendered send that is %s, before anything is sent',
      async (_name, value) => {
        const { service, provider, audit } = build()

        const refused = service.send({ ...base(), auditPurpose: value as string })

        await expect(refused).rejects.toMatchObject({
          code: 'notification.invalid_scope_identifier',
          response: {
            error: expect.objectContaining({
              details: expect.objectContaining({ boundary: 'EmailService', parameter: 'purpose' })
            })
          }
        })
        expect(provider.send).not.toHaveBeenCalled()
        expect(audit.create).not.toHaveBeenCalled()
      }
    )

    it('should not carry the refused purpose in the error', async () => {
      const { service } = build()

      const error: unknown = await service
        .send({ ...base(), auditPurpose: 'secret.value' })
        .catch((e: unknown) => e)

      expect(JSON.stringify(error)).not.toContain('secret.value')
    })

    it('should refuse the purpose before the preference is asked', async () => {
      const store = new InMemoryNotificationPreferenceStore()
      const audit = makeAudit()
      const provider = makeProvider()
      const resolved = resolveOptions({
        preferences: { events: [{ key: 'x', channels: ['email'], defaults: {} }], store },
        audit: { repository: audit, swallowErrors: true }
      })
      const preferences = new NotificationPreferencesService(resolved, audit, store)
      const isAllowed = jest.spyOn(preferences, 'isAllowed')
      const service = new EmailService(
        {
          ...makeOptions(),
          ...(resolved.preferences ? { preferences: resolved.preferences } : {})
        },
        provider,
        makeRenderer(),
        audit,
        undefined,
        preferences
      )
      audit.create.mockClear()

      await expect(
        service.send({
          ...base(),
          auditPurpose: 'bad purpose',
          preference: { userId: 'u1', event: 'x' }
        })
      ).rejects.toMatchObject({ code: 'notification.invalid_scope_identifier' })

      expect(isAllowed).not.toHaveBeenCalled()
      expect(provider.send).not.toHaveBeenCalled()
      expect(audit.create).not.toHaveBeenCalled()
    })

    it('should record a template key outside the purpose set as it always did', async () => {
      const { service, audit } = build()

      await service.sendTemplate(input({ template: 'welcome.v2' }))

      expect(audit.create).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'welcome.v2' }))
    })
  })
})

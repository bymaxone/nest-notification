/**
 * @fileoverview Specifies the startup warning for an OTP channel whose default email template
 * cannot be found: when it fires, when it stays silent, that it names the hosts it does not
 * apply to, and that the check can never break or delay boot. A renderer that rejects with a revoked
 * proxy is run through `__tests__/unhandled.scenarios.ts`, in this process and in a child process: a
 * throw while the line is written would end unhandled, which a test worker's `process` never sees.
 * @layer application
 */
import { Logger } from '@nestjs/common'
import * as vm from 'node:vm'

import { resolveOptions } from '../config/resolved-options'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import type { IEmailProvider } from '../interfaces/email-provider.interface'
import type { IEmailTemplateRenderer } from '../interfaces/email-template-renderer.interface'
import { BIDI_OVERRIDE, hasRawControl } from '../providers/__tests__/has-raw-control'
import { inBothProcesses, scenariosForSuite } from '../__tests__/real-process.fixture'
import { InMemoryOtpStorage } from '../providers/in-memory-otp.storage'

import { makeAudit, makeProvider, makeRenderer } from './__tests__/email-service.fixtures'
import { dummyRepo } from './__tests__/otp-service.fixtures'
import * as scenarios from './__tests__/unhandled.scenarios'
import { EmailService } from './email.service'
import { OtpService } from './otp.service'
import { loggedAll, loggedErr, loggedEvent, loggedText } from '../__tests__/logged'

const CODE = 'BYMAX_NOTIFICATION_OTP_TEMPLATE_NOT_RESOLVED'

/** Lets every detached promise the hook started run to completion. */
const settle = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

interface Setup {
  readonly service: OtpService
  readonly renderer: jest.Mocked<IEmailTemplateRenderer>
  readonly provider: jest.Mocked<IEmailProvider>
}

/** An OTP channel with an email channel behind it, unless `email` is false. */
const build = (
  opts: {
    otp?: boolean
    email?: boolean
    configured?: boolean
    locale?: string
    storage?: InMemoryOtpStorage
  } = {}
): Setup => {
  const { otp = true, email = true, configured = true, locale = 'en', storage } = opts
  const options: ResolvedNotificationOptions = resolveOptions({
    global: { defaultLocale: locale },
    ...(otp ? { otp: { storage: InMemoryOtpStorage } } : {}),
    ...(email
      ? {
          email: {
            provider: makeProvider(),
            defaultFrom: 'no-reply@acme.com'
          }
        }
      : {}),
    audit: { repository: dummyRepo }
  })
  const provider = makeProvider()
  provider.isConfigured.mockReturnValue(configured)
  const renderer = makeRenderer()
  renderer.hasTemplate.mockResolvedValue(false)
  const emailService = email
    ? new EmailService(options, provider, renderer, makeAudit())
    : undefined
  const service = new OtpService(
    options,
    storage ?? new InMemoryOtpStorage(),
    makeAudit(),
    emailService
  )
  return { service, renderer, provider }
}

describe('OtpService startup warning for an unresolved default template', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const ours = (): string[] =>
    warn.mock.calls.map((call) => loggedAll(call)).filter((line) => line.includes(CODE))

  // The case the warning exists for.
  it('should warn when otp_code resolves in neither the default locale nor en', async () => {
    const { service } = build({ locale: 'pt-BR' })

    service.onModuleInit()
    await settle()

    expect(ours()).toHaveLength(1)
    expect(ours()[0]).toContain('otp_code')
    expect(ours()[0]).toContain('pt-BR')
    expect(ours()[0]).toContain('DefaultTemplateRenderer')
  })

  // The line is read by hosts it does not apply to, and says so.
  it('should name the hosts the warning does not apply to', async () => {
    const { service } = build()

    service.onModuleInit()
    await settle()

    expect(ours()[0]).toContain('emailTemplate')
    expect(ours()[0]).toContain('manual')
  })

  // The whole line is the contract a host reads at 3 a.m.: pin it by value, not by fragments.
  it('should log exactly the documented line', async () => {
    const { service } = build({ locale: 'pt-BR' })

    service.onModuleInit()
    await settle()

    expect(ours()).toEqual([
      "[BYMAX_NOTIFICATION_OTP_TEMPLATE_NOT_RESOLVED] The email template 'otp_code' resolves for neither 'pt-BR' nor 'en', " +
        'so the first generate() that delivers by email fails with TEMPLATE_NOT_FOUND. ' +
        "Register 'otp_code' in your template renderer (DefaultTemplateRenderer takes it under 'otp_code::en'). " +
        'Ignore this line if every generate() call passes emailTemplate, if you deliver manually, ' +
        'or if your renderer loads its templates after startup.'
    ])
  })

  // With 'en' as the default locale the fallback is the same locale: the line names it once.
  it('should name the locale once when the default locale is en', async () => {
    const { service } = build({ locale: 'en' })

    service.onModuleInit()
    await settle()

    expect(ours()).toEqual([
      "[BYMAX_NOTIFICATION_OTP_TEMPLATE_NOT_RESOLVED] The email template 'otp_code' does not resolve for 'en', " +
        'so the first generate() that delivers by email fails with TEMPLATE_NOT_FOUND. ' +
        "Register 'otp_code' in your template renderer (DefaultTemplateRenderer takes it under 'otp_code::en'). " +
        'Ignore this line if every generate() call passes emailTemplate, if you deliver manually, ' +
        'or if your renderer loads its templates after startup.'
    ])
  })

  // The variant for a renderer that could not answer is pinned the same way.
  it('should log exactly the documented line when the check cannot run', async () => {
    const { service, renderer } = build()
    renderer.hasTemplate.mockRejectedValue(new Error('store down'))

    service.onModuleInit()
    await settle()

    const call = warn.mock.calls.find((entry) => loggedText(entry).includes(CODE))
    // The line is the library's own text; the renderer's words are in the error, not in it.
    expect(loggedText(call)).toBe(
      "[BYMAX_NOTIFICATION_OTP_TEMPLATE_NOT_RESOLVED] Could not check whether the email template 'otp_code' resolves " +
        '(the renderer error is in the err field); if it does not, the first generate() that delivers by email fails with TEMPLATE_NOT_FOUND.'
    )
    expect(loggedErr(call)?.message).toBe('store down')
  })

  // The renderer's error text is not ours: a line feed in it would start a second record in any
  // log that writes lines, so the line carries it with every control written as a visible sequence.
  it('should write a control character of the renderer error as a visible sequence', async () => {
    const { service, renderer } = build()
    renderer.hasTemplate.mockRejectedValue(new Error(`store\ndown ${BIDI_OVERRIDE}`))

    service.onModuleInit()
    await settle()

    const lines = ours()
    expect(lines).toHaveLength(1)
    expect(hasRawControl(String(lines[0]))).toBe(false)
    expect(lines[0]).toContain('store\\ndown \\u202e')
  })

  // One line per process, however often the hook runs.
  it('should warn once', async () => {
    const { service } = build()

    service.onModuleInit()
    service.onModuleInit()
    await settle()

    expect(ours()).toHaveLength(1)
  })

  // Each condition, flipped alone, silences the line.
  it.each([
    ['there is no OTP channel', { otp: false }],
    ['there is no email channel', { email: false }],
    ['the email provider is not configured', { configured: false }]
  ])('should stay silent when %s', async (_label, opts) => {
    const { service, renderer } = build(opts)

    service.onModuleInit()
    await settle()

    expect(ours()).toHaveLength(0)
    expect(renderer.hasTemplate).not.toHaveBeenCalled()
  })

  it('should stay silent when the default locale has the template', async () => {
    const { service, renderer } = build({ locale: 'pt-BR' })
    renderer.hasTemplate.mockImplementation(async (_t, locale) => locale === 'pt-BR')

    service.onModuleInit()
    await settle()

    expect(ours()).toHaveLength(0)
  })

  it('should stay silent when only the en fallback has the template', async () => {
    const { service, renderer } = build({ locale: 'pt-BR' })
    renderer.hasTemplate.mockImplementation(async (_t, locale) => locale === 'en')

    service.onModuleInit()
    await settle()

    expect(ours()).toHaveLength(0)
  })

  // A storage that carries failures returns early from its own check; this one is separate.
  it('should still check when the storage carries failures', async () => {
    const { service } = build()

    service.onModuleInit()
    await settle()

    expect(ours()).toHaveLength(1)
  })

  // The storage check returns early for a storage that cannot carry failures; that must not
  // skip this one, and neither line may hide the other.
  it('should warn about the template and the storage independently', async () => {
    const storage = new InMemoryOtpStorage()
    Object.defineProperty(storage, 'recordFailure', { value: undefined })
    const { service } = build({ storage })

    service.onModuleInit()
    await settle()

    const lines = warn.mock.calls.map((call) => loggedAll(call))
    expect(warn.mock.calls.map((call) => loggedEvent(call))).toContain(
      'NOTIFICATION_OTP_FAILURES_NOT_CARRIED'
    )
    expect(lines.filter((line) => line.includes('OTP_FAILURES_NOT_CARRIED'))).toHaveLength(1)
    expect(ours()).toHaveLength(1)
  })

  // What the warning predicts: the first email delivery fails, and says how to fix it.
  it('should fail the first email delivery with the remedy the warning predicts', async () => {
    const { service } = build()

    const error: unknown = await service
      .generate({ tenantId: 'acme', recipient: 'jane@acme.com', purpose: 'email_verification' })
      .catch((thrown: unknown) => thrown)

    expect(error).toMatchObject({ code: 'notification.template_not_found' })
    expect(
      (error as { getResponse: () => { error: { details: { remedy: string } } } }).getResponse()
        .error.details.remedy
    ).toContain("'otp_code'")
  })

  describe('a renderer that cannot answer', () => {
    // The hook itself does not throw, whatever the renderer does.
    it.each([
      [
        'throws synchronously',
        (): never => {
          throw new Error('store down')
        },
        'store down'
      ],
      [
        'rejects with an Error',
        async (): Promise<boolean> => Promise.reject(new Error('refused')),
        'refused'
      ],
      [
        'rejects with a plain { message }',
        async (): Promise<boolean> => Promise.reject({ message: 'plain failure' }),
        'plain failure'
      ],
      [
        'rejects with an Error from another realm',
        async (): Promise<boolean> =>
          Promise.reject(vm.runInNewContext('new Error("foreign failure")')),
        'foreign failure'
      ],
      [
        'rejects with an object with no prototype',
        async (): Promise<boolean> => Promise.reject(Object.create(null)),
        'unprintable error'
      ]
    ])('should warn, not throw, when hasTemplate %s', async (_label, hasTemplate, reason) => {
      const { service, renderer } = build()
      renderer.hasTemplate.mockImplementation(hasTemplate)

      expect(() => service.onModuleInit()).not.toThrow()
      await settle()

      expect(ours()).toHaveLength(1)
      expect(ours()[0]).toContain('Could not check')
      expect(ours()[0]).toContain(reason)
    })

    // A probe that never settles must not hold boot: the hook returns at once, with nothing logged.
    it('should return at once and stay quiet while hasTemplate never settles', async () => {
      const { service, renderer } = build()
      renderer.hasTemplate.mockImplementation(() => new Promise<boolean>(() => undefined))

      const result: unknown = service.onModuleInit()
      await settle()

      expect(result).toBeUndefined()
      expect(ours()).toHaveLength(0)
    })
  })
})

// A type test on a revoked proxy throws, and the line is written from a detached promise: a throw
// there would end as an unhandled rejection, which only a real process reports.
describe('OtpService startup warning, in a process that reports unhandled rejections', () => {
  const batch = scenariosForSuite('src/server/services/__tests__/unhandled.scenarios.ts', [
    { name: 'templateCheckRevokedProxy' }
  ])

  it('should warn, with nothing unhandled, when hasTemplate rejects with a revoked proxy', async () => {
    expect(await inBothProcesses(scenarios, batch, 'templateCheckRevokedProxy')).toStrictEqual({
      inProcess: 'unprintable error',
      child: { outcome: 'unprintable error', unhandled: [] }
    })
  })
})

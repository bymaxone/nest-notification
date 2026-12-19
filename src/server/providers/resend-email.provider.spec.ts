/**
 * @fileoverview Pins ResendEmailProvider: from-header and attachment mapping, lazy single SDK
 *   initialization with retry after a failed load, and failure handling that scrubs echoed body
 *   content, API key and declared values from the logged error, or withholds provider text.
 * @layer infrastructure
 */

import { inspect } from 'node:util'

import { Logger } from '@nestjs/common'

import { NotificationException } from '../errors/notification-exception'
import type { EmailSendOptions } from '../interfaces/email-provider.interface'

import { BIDI_OVERRIDE, hasRawControl } from './__tests__/has-raw-control'
import { ResendEmailProvider } from './resend-email.provider'
import { loggedAll, loggedEvent, loggedText } from '../__tests__/logged'

// `mock`-prefixed names are allowed inside the hoisted jest.mock factory.
const mockSend = jest.fn()
const mockResendCtor = jest.fn()
// Toggled on (with a registry reset) to simulate the optional peer dep being absent.
let mockResendMissing = false
// A failure to raise from the import that is NOT a missing module — the loader must
// report it as itself rather than as an absent package.
let mockResendFailure: (Error & { code?: string }) | null = null

// `resend` is an optional peer dep that is NOT installed; the virtual flag lets
// jest register a mock module for the lazy `import('resend')`. After a
// `jest.resetModules()` the factory re-runs and honours `mockResendMissing`.
jest.mock(
  'resend',
  () => {
    if (mockResendFailure) {
      throw mockResendFailure
    }
    if (mockResendMissing) {
      // The shape Node 24 produces for an absent top-level package: the code, plus a
      // message naming THIS specifier. The loader needs both — an installed package
      // with a missing transitive dependency carries the same code.
      const error: Error & { code?: string } = new Error(
        "Cannot find package 'resend' imported from /app/index.mjs"
      )
      error.code = 'ERR_MODULE_NOT_FOUND'
      throw error
    }
    return { __esModule: true, Resend: mockResendCtor }
  },
  { virtual: true }
)

const baseOptions: EmailSendOptions = {
  to: 'jane@acme.com',
  from: 'noreply@acme.com',
  subject: 'Your code',
  html: '<p>Secret 123456</p>',
  text: 'Secret 123456'
}

/** The attachments of the payload the SDK got, as plain objects: the payload has no prototype by design. */
function sentAttachments(): unknown {
  const attachments = mockSend.mock.calls[0]?.[0].attachments as object[]
  return attachments.map((attachment) => ({ ...attachment }))
}

describe('ResendEmailProvider', () => {
  beforeEach(() => {
    mockResendFailure = null
    mockResendCtor.mockImplementation(() => ({ emails: { send: mockSend } }))
    mockSend.mockResolvedValue({ data: { id: 'msg_123' }, error: null })
  })

  // A Jest suite without `--experimental-vm-modules` cannot service a dynamic import
  // at all, while the package sits in node_modules. Reporting that as "not installed"
  // sends the consumer to reinstall a package they already have.
  it('should not blame a missing package when the import fails for another reason', async () => {
    const failure: Error & { code?: string } = new Error(
      'A dynamic import callback was invoked without --experimental-vm-modules'
    )
    failure.code = 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG'
    mockResendFailure = failure
    jest.resetModules()

    const thrown = (await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((error: unknown) => error)) as Error

    // Exact, not substring: the whole point is that it must NOT read "not installed".
    expect(thrown.message).toBe(
      'Failed to load `resend`: A dynamic import callback was invoked without --experimental-vm-modules'
    )
  })

  // The SDK takes the content id of an inline image as `contentId`; the disposition has no field of
  // its own at Resend, so it is not sent.
  it('should send the content id of an inline attachment as contentId, and no disposition', async () => {
    await new ResendEmailProvider({ apiKey: 'k' }).send({
      ...baseOptions,
      attachments: [
        {
          filename: 'logo.png',
          content: Buffer.from('png'),
          contentType: 'image/png',
          cid: 'logo-image',
          contentDisposition: 'inline'
        },
        { filename: 'plain.txt', content: 'eA==' }
      ]
    })

    expect(sentAttachments()).toStrictEqual([
      {
        filename: 'logo.png',
        content: Buffer.from('png'),
        contentType: 'image/png',
        contentId: 'logo-image'
      },
      { filename: 'plain.txt', content: 'eA==' }
    ])
  })

  it.each([
    ['inline with no cid', { filename: 'a.txt', content: 'eA==', contentDisposition: 'inline' }],
    [
      'attachment with a cid',
      { filename: 'a.txt', content: 'eA==', cid: 'logo', contentDisposition: 'attachment' }
    ]
  ] as const)(
    'should refuse a %s before anything is sent, since Resend would drop the disposition',
    async (_label, attachment) => {
      const sending = new ResendEmailProvider({ apiKey: 'k' }).send({
        ...baseOptions,
        attachments: [attachment]
      })

      await expect(sending).rejects.toBeInstanceOf(NotificationException)
      const refusal = await sending.catch((error: unknown) => error)
      expect(JSON.stringify((refusal as NotificationException).getResponse())).toContain(
        '[ResendEmailProvider] attachments Resend inlines an attachment by its cid only'
      )
      expect(mockSend).not.toHaveBeenCalled()
    }
  )

  it('should send an attachment whose disposition agrees with its cid, and one with no disposition', async () => {
    await new ResendEmailProvider({ apiKey: 'k' }).send({
      ...baseOptions,
      attachments: [
        { filename: 'a.txt', content: 'eA==', contentDisposition: 'attachment' },
        { filename: 'b.txt', content: 'eA==', cid: 'logo' }
      ]
    })

    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it('should read the cid and the disposition of an attachment once, judging what it sends', async () => {
    const reads: string[] = []
    const attachment = {
      filename: 'a.txt',
      content: 'eA==',
      get cid(): string {
        reads.push('cid')
        return 'logo'
      },
      get contentDisposition(): 'inline' {
        reads.push('contentDisposition')
        return 'inline'
      }
    }

    await new ResendEmailProvider({ apiKey: 'k' }).send({
      ...baseOptions,
      attachments: [attachment]
    })

    expect(reads).toStrictEqual(['cid', 'contentDisposition'])
  })

  it('should keep the availability code on a failure whose provider text is withheld', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    mockSend.mockResolvedValue({ data: null, error: { message: 'down', statusCode: 503 } })

    const caught = (await new ResendEmailProvider({ apiKey: 'k' })
      .send({ ...baseOptions, publishProviderText: false })
      .catch((error: unknown) => error)) as Error & { code?: string }

    expect(caught.message).toBe('Resend send failed')
    expect(caught.code).toBe('EUNAVAILABLE')
  })

  it.each([[undefined], [false]])(
    'should drop a provider code that holds a declared secret (publishProviderText %s)',
    async (publishProviderText) => {
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      mockSend.mockRejectedValue(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))
      const secret = 'ECONN'

      const caught = (await new ResendEmailProvider({ apiKey: 'k' })
        .send({
          ...baseOptions,
          redactValues: [secret],
          ...(publishProviderText === undefined ? {} : { publishProviderText })
        })
        .catch((error: unknown) => error)) as Error

      expect('code' in caught).toBe(false)
      expect(loggedAll(warnSpy.mock.calls[0])).not.toContain('ECONNREFUSED')
      warnSpy.mockRestore()
    }
  )

  it('should give a withheld failure no code of its own when the provider sent none', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    mockSend.mockResolvedValue({ data: null, error: { message: 'bad request', statusCode: 422 } })

    const caught = (await new ResendEmailProvider({ apiKey: 'k' })
      .send({ ...baseOptions, publishProviderText: false })
      .catch((error: unknown) => error)) as Error

    expect('code' in caught).toBe(false)
  })

  it('should log and throw a failure with the address the provider quoted masked', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    mockSend.mockResolvedValue({
      data: null,
      error: { message: 'The to address bob@x.com is invalid' }
    })

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((error: unknown) => error)

    const everything = `${loggedAll(warnSpy.mock.calls[0])}\n${String((caught as Error).message)}`
    expect(everything).toContain('The to address [address] is invalid')
    expect(everything).not.toContain('bob@x.com')
    warnSpy.mockRestore()
  })

  it('should send an attachment that has no filename and no content type as its content alone', async () => {
    await new ResendEmailProvider({ apiKey: 'k' }).send({
      ...baseOptions,
      attachments: [{ content: 'eA==' } as never]
    })

    expect(sentAttachments()).toStrictEqual([{ content: 'eA==' }])
  })

  // An attachment can be an instance of a class whose fields are getters; they are sent like any other.
  it('should send the fields of an attachment that come from prototype getters', async () => {
    class FromClass {
      get filename(): string {
        return 'logo.png'
      }
      get content(): Buffer {
        return Buffer.from('png')
      }
      get contentType(): string {
        return 'image/png'
      }
      get cid(): string {
        return 'logo-image'
      }
    }

    await new ResendEmailProvider({ apiKey: 'k' }).send({
      ...baseOptions,
      attachments: [new FromClass()]
    })

    expect(sentAttachments()).toStrictEqual([
      {
        filename: 'logo.png',
        content: Buffer.from('png'),
        contentType: 'image/png',
        contentId: 'logo-image'
      }
    ])
  })

  // Identity + configured-state derive purely from the presence of an API key.
  it('should report name "resend" and reflect apiKey presence in isConfigured', () => {
    expect(new ResendEmailProvider({ apiKey: 'k' }).name).toBe('resend')
    expect(new ResendEmailProvider({ apiKey: 'k' }).isConfigured()).toBe(true)
    expect(new ResendEmailProvider({}).isConfigured()).toBe(false)
    expect(new ResendEmailProvider().isConfigured()).toBe(false)
  })

  // Without an API key the lazy client cannot be built — fail closed with a clear message.
  it('should throw "missing API key" when send is called without an apiKey', async () => {
    await expect(new ResendEmailProvider({}).send(baseOptions)).rejects.toThrow('missing API key')
  })

  // A display name must be folded into the RFC-5322 "Name <email>" from header.
  it('should build the from header as "Name <email>" when fromName is provided', async () => {
    const provider = new ResendEmailProvider({ apiKey: 'k' })

    const result = await provider.send({ ...baseOptions, fromName: 'Acme' })

    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'Acme <noreply@acme.com>' }),
      { signal: expect.any(AbortSignal) }
    )
    expect(result).toEqual({ messageId: 'msg_123' })
  })

  // Without a display name the bare from address is used.
  // SMTP refuses a line break in the display name; the Resend adapter builds the same header by
  // concatenation, so it holds the name to the same rule before anything is loaded or sent.
  it.each([
    ['CRLF', 'Acme\r\nBcc: attacker@evil.com'],
    ['LF', 'Acme\nBcc: attacker@evil.com'],
    ['CR', 'Acme\rBcc: attacker@evil.com']
  ])('should refuse a fromName carrying a %s before anything is sent', async (_kind, fromName) => {
    const sending = new ResendEmailProvider({ apiKey: 'k' }).send({ ...baseOptions, fromName })

    await expect(sending).rejects.toBeInstanceOf(NotificationException)
    const refusal = await sending.catch((error: unknown) => error)
    expect(JSON.stringify((refusal as NotificationException).getResponse())).toContain(
      '[ResendEmailProvider] fromName must not contain a line break'
    )
    expect(JSON.stringify((refusal as NotificationException).getResponse())).not.toContain(
      'attacker'
    )
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('should use the bare from address when fromName is absent', async () => {
    await new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ from: 'noreply@acme.com' }), {
      signal: expect.any(AbortSignal)
    })
  })

  // With neither fromName nor from, the from header falls back to an empty string.
  it('should fall back to an empty from header when neither fromName nor from is set', async () => {
    const { from: _from, ...withoutFrom } = baseOptions

    await new ResendEmailProvider({ apiKey: 'k' }).send(withoutFrom)

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ from: '' }), {
      signal: expect.any(AbortSignal)
    })
  })

  // A display name with NO address must not emit the broken `Name <undefined>` /
  // `Name <>` header — it falls back to the bare (empty) address instead.
  it('should not apply the display-name format when fromName is set but from is absent', async () => {
    const { from: _from, ...withoutFrom } = baseOptions

    await new ResendEmailProvider({ apiKey: 'k' }).send({ ...withoutFrom, fromName: 'Acme' })

    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ from: '' }), {
      signal: expect.any(AbortSignal)
    })
  })

  // The SDK client is instantiated once and reused across sends (lazy + cached).
  it('should construct the SDK client only once across multiple sends', async () => {
    const provider = new ResendEmailProvider({ apiKey: 'k' })

    await provider.send(baseOptions)
    await provider.send(baseOptions)

    expect(mockResendCtor).toHaveBeenCalledTimes(1)
    expect(mockSend).toHaveBeenCalledTimes(2)
  })

  // Concurrent first sends must share one in-flight init: the dynamic import and
  // constructor run exactly once even when several callers race on a fresh provider.
  it('should perform the dynamic import only once under concurrent first sends', async () => {
    const provider = new ResendEmailProvider({ apiKey: 'k' })

    await Promise.all([provider.send(baseOptions), provider.send(baseOptions)])

    expect(mockResendCtor).toHaveBeenCalledTimes(1)
    expect(mockSend).toHaveBeenCalledTimes(2)
  })

  // A failed init must not permanently brick the provider: the cached promise is
  // dropped so a later send re-imports and succeeds once the dependency is present.
  it('should reset the cached init after a failed load so a later send can retry', async () => {
    const provider = new ResendEmailProvider({ apiKey: 'k' })
    mockResendMissing = true
    jest.resetModules() // force the virtual mock factory to throw on the first import

    await expect(provider.send(baseOptions)).rejects.toThrow('`resend` package is not installed')

    mockResendMissing = false
    jest.resetModules() // the dependency is "installed" again

    await expect(provider.send(baseOptions)).resolves.toEqual({ messageId: 'msg_123' })
    expect(mockResendCtor).toHaveBeenCalledTimes(1)
  })

  // A provider error is surfaced as an Error and logged WITHOUT the email body.
  it('should propagate a Resend error and never log the body', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'rate limited' } })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)).rejects.toThrow(
      'Resend send failed: rate limited'
    )
    const logged = loggedAll(warnSpy.mock.calls[0])
    expect(loggedEvent(warnSpy.mock.calls[0])).toBe('NOTIFICATION_RESEND_SEND_FAILED')
    expect(logged).toContain('rate limited')
    expect(logged).not.toContain('Secret 123456')
  })

  // SECURITY: a policy/DLP rejection that quotes the rejected content puts the
  // body — and the OTP inside it — into the SDK error message. The echoed
  // excerpt is scrubbed from the warn line and the thrown message with no
  // declaration, mirroring the SMTP provider.
  it('should scrub echoed body content out of an SDK error', async () => {
    const body = String(baseOptions.html)
    mockSend.mockResolvedValue({
      data: null,
      error: { message: `content rejected by policy - body was: ${body.slice(0, 40)}` }
    })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)).rejects.toThrow(
      /^Resend send failed: content rejected by policy/
    )
    const logged = loggedAll(warnSpy.mock.calls[0])
    expect(logged).toContain('[redacted]')
    expect(logged).not.toContain('Secret 123456')
    warnSpy.mockRestore()
  })

  // An echo of the PLAIN-TEXT part alone must be detected too — pins the
  // text-reference branch.
  it('should scrub content echoed only from the text body', async () => {
    const textOnly = 'plain-only sentence with code 998877 inside it'
    mockSend.mockResolvedValue({
      data: null,
      error: { message: `rejected: ${textOnly.slice(0, 40)}` }
    })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(
      new ResendEmailProvider({ apiKey: 'k' }).send({ ...baseOptions, text: textOnly })
    ).rejects.toThrow(/^Resend send failed: rejected: \[redacted\]/)
    expect(loggedAll(warnSpy.mock.calls[0])).not.toContain('998877')
    warnSpy.mockRestore()
  })

  // An options set WITHOUT a plain-text part must not break the scrub — pins
  // the `options.text` guard's absent side.
  it('should handle an SDK error when no text body was sent', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'quota exceeded' } })
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const { text: _text, ...withoutText } = baseOptions

    await expect(new ResendEmailProvider({ apiKey: 'k' }).send(withoutText)).rejects.toThrow(
      'Resend send failed: quota exceeded'
    )
  })

  it('should keep every word of the provider out of the line itself', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'mailbox jane@acme.com unknown' } })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await new ResendEmailProvider({ apiKey: 're_logescape_key' })
      .send(baseOptions)
      .catch(() => undefined)

    expect(loggedText(warnSpy.mock.calls[0])).toBe(
      '[RESEND_SEND_FAILED] The send failed; the provider error is in the err field.'
    )
    warnSpy.mockRestore()
  })

  // The SDK's message is not ours: a line feed in it would start a second record in any log that
  // writes lines. The warn line carries the reason with every control written as a visible
  // sequence; the thrown message keeps the text as it came.
  it('should write a control character of an SDK error as a visible sequence', async () => {
    const message = `rate\nforged [RESEND_SEND_FAILED] ok${BIDI_OVERRIDE}`
    mockSend.mockResolvedValue({ data: null, error: { message } })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(
      new ResendEmailProvider({ apiKey: 're_logescape_key' }).send(baseOptions)
    ).rejects.toThrow(`Resend send failed: ${message}`)
    const logged = loggedAll(warnSpy.mock.calls[0])
    expect(hasRawControl(logged)).toBe(false)
    expect(logged).toContain('Resend send failed: rate\\nforged [RESEND_SEND_FAILED] ok\\u202e')
    warnSpy.mockRestore()
  })

  // The escape runs AFTER the scrub: a declared secret with a line feed is still matched as written.
  it('should scrub a declared value that holds a line feed before escaping', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'rejected: pass\nword' } })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(
      new ResendEmailProvider({ apiKey: 're_logescape_key' }).send({
        ...baseOptions,
        redactValues: ['pass\nword']
      })
    ).rejects.toThrow('Resend send failed: rejected: [redacted]')
    expect(loggedAll(warnSpy.mock.calls[0])).toContain('Resend send failed: rejected: [redacted]')
    warnSpy.mockRestore()
  })

  // The SDK would send these parts as content the echo scrub cannot read, so the provider refuses
  // them before it calls the API.
  it.each([
    ['html', { html: Buffer.from('<p>x</p>') }],
    ['html', { html: { path: '/etc/hostname' } }],
    ['text', { text: Buffer.from('x') }],
    ['text', { text: new Uint8Array(2) }],
    ['text', { text: 42 }]
  ])('should refuse a %s part that is not a string', async (part, override) => {
    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send({ ...baseOptions, ...override } as never)
      .catch((error: unknown) => error)

    expect(caught).toBeInstanceOf(NotificationException)
    expect(caught).toMatchObject({ code: 'notification.email_missing_body' })
    expect((caught as NotificationException).getResponse()).toMatchObject({
      error: { details: { part } }
    })
    expect(mockSend).not.toHaveBeenCalled()
  })

  // A send with no html part fails with the Resend error, not a TypeError, with the
  // declared values, the API key and an echo of the text part removed.
  it('should scrub the error of a send that has no html part', async () => {
    const text = 'Your password reset code is 998877. It expires shortly.'
    const apiKey = 're_nohtml_key'
    mockSend.mockResolvedValue({
      data: null,
      error: { message: `bad key ${apiKey} for secret42, body was: ${text.slice(2, 50)}` }
    })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const caught: unknown = await new ResendEmailProvider({ apiKey })
      .send({ ...baseOptions, html: undefined, text, redactValues: ['secret42'] } as never)
      .catch((error: unknown) => error)

    expect(caught).not.toBeInstanceOf(TypeError)
    expect((caught as Error).message).toMatch(/^Resend send failed: bad key \[redacted\] for/)
    for (const leaked of [apiKey, 'secret42', '998877']) {
      expect((caught as Error).message).not.toContain(leaked)
      expect(loggedAll(warnSpy.mock.calls[0])).not.toContain(leaked)
    }
    warnSpy.mockRestore()
  })

  // Declared secrets travel as `redactValues` and are scrubbed even when the
  // echo is too short for detection.
  it('should scrub declared redactValues out of an SDK error', async () => {
    mockSend.mockResolvedValue({ data: null, error: { message: 'rejected: 998877' } })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(
      new ResendEmailProvider({ apiKey: 'k' }).send({ ...baseOptions, redactValues: ['998877'] })
    ).rejects.toThrow('Resend send failed: rejected: [redacted]')
    expect(loggedAll(warnSpy.mock.calls[0])).not.toContain('998877')
    warnSpy.mockRestore()
  })

  // An auth-style error can echo the API key back — it is secret material and
  // scrubbed like the SMTP credentials are.
  it('should scrub the API key out of an SDK error', async () => {
    const apiKey = 're_LEAKCANARY_key'
    mockSend.mockResolvedValue({ data: null, error: { message: `invalid key: ${apiKey}` } })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(new ResendEmailProvider({ apiKey }).send(baseOptions)).rejects.toThrow(
      'Resend send failed: invalid key: [redacted]'
    )
    expect(loggedAll(warnSpy.mock.calls[0])).not.toContain(apiKey)
    warnSpy.mockRestore()
  })

  // SECURITY: the SDK can REJECT instead of resolving `{ error }` — a transport
  // or fetch failure whose message quotes the request body. That path bypassed
  // the result-error branch entirely and threw the raw error, so the echoed
  // body reached the log and the audit entry unscrubbed.
  it('should scrub a rejected SDK call the same way as an error result', async () => {
    const body = String(baseOptions.html)
    mockSend.mockRejectedValue(new Error(`fetch failed sending: ${body.slice(0, 40)}`))
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)).rejects.toThrow(
      /^Resend send failed: fetch failed sending: \[redacted\]/
    )
    const logged = loggedAll(warnSpy.mock.calls[0])
    expect(logged).toContain('[redacted]')
    expect(logged).not.toContain('Secret 123456')
    warnSpy.mockRestore()
  })

  // A rejection can carry a non-Error value; it must still produce a usable
  // message rather than "[object Object]", and declared secrets still go.
  it('should stringify and scrub a non-Error rejection', async () => {
    mockSend.mockRejectedValue('ECONNRESET while sending 998877')
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(
      new ResendEmailProvider({ apiKey: 'k' }).send({ ...baseOptions, redactValues: ['998877'] })
    ).rejects.toThrow('Resend send failed: ECONNRESET while sending [redacted]')
  })

  // SECURITY: with `publishProviderText: false` nothing the API wrote reaches
  // the log or the thrown message. Resend answers with prose rather than an
  // SMTP reply, so there is no code to fall back on — the failure publishes
  // only that it happened.
  it('should publish no provider text when it is withheld', async () => {
    const body = String(baseOptions.html)
    mockSend.mockResolvedValue({
      data: null,
      error: { message: `rejected by policy - body was: ${body}` }
    })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const thrown: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send({ ...baseOptions, publishProviderText: false })
      .catch((error: unknown) => error)

    expect((thrown as Error).message).toBe('Resend send failed')
    expect(loggedAll(warnSpy.mock.calls[0])).toBe('[RESEND_SEND_FAILED] (provider text withheld)')
    expect(loggedAll(warnSpy.mock.calls[0])).not.toContain('Secret 123456')
    warnSpy.mockRestore()
  })

  // SECURITY: the SDK's error object is consumer code, so its `message` is read
  // fail-closed — a hostile getter must not escape before the withholding
  // branch, nor leak through the published path.
  it('should withhold when the SDK error message getter throws', async () => {
    const hostileError = {}
    Object.defineProperty(hostileError, 'message', {
      get: (): never => {
        throw new Error('getter leaked 998877')
      },
      enumerable: true
    })
    mockSend.mockResolvedValue({ data: null, error: hostileError })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const thrown: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send({ ...baseOptions, publishProviderText: false })
      .catch((error: unknown) => error)

    expect((thrown as Error).message).toBe('Resend send failed')
    expect(loggedAll(warnSpy.mock.calls[0])).not.toContain('998877')
    warnSpy.mockRestore()
  })

  // The same hostile shape on the PUBLISHED path fails closed to the marker
  // rather than escaping with the getter's own error.
  it('should fail closed when the SDK error message getter throws', async () => {
    const hostileError = {}
    Object.defineProperty(hostileError, 'message', {
      get: (): never => {
        throw new Error('getter leaked 998877')
      },
      enumerable: true
    })
    mockSend.mockResolvedValue({ data: null, error: hostileError })
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await expect(new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)).rejects.toThrow(
      'Resend send failed: [redacted]'
    )
    expect(loggedAll(warnSpy.mock.calls[0])).not.toContain('998877')
    warnSpy.mockRestore()
  })

  // A success result with no message id is a contract violation — fail loudly.
  it('should throw when the SDK returns no message id', async () => {
    mockSend.mockResolvedValue({ data: null, error: null })

    await expect(new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)).rejects.toThrow(
      'Resend returned no message ID'
    )
  })

  // When the optional peer dep is missing, point the consumer at the install command.
  it('should throw a helpful error when the resend package is not installed', async () => {
    mockResendMissing = true
    jest.resetModules() // force the virtual mock factory to re-run and throw

    try {
      await expect(new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)).rejects.toThrow(
        '`resend` package is not installed'
      )
    } finally {
      mockResendMissing = false
    }
  })
  it('keeps the API key out of every serialization path', () => {
    // The provider is registered in the container, so anything that renders it
    // incidentally reaches its options: a structured logger formatting its
    // arguments, an error reporter capturing the scope of a throw, an object
    // spread. `showHidden` is asserted because it is what defeats a merely
    // non-enumerable property.
    const apiKey = 're_LEAKCANARY_secret'
    const provider = new ResendEmailProvider({ apiKey })

    expect(JSON.stringify(provider)).not.toContain(apiKey)
    expect(JSON.stringify({ ...provider })).not.toContain(apiKey)
    expect(inspect(provider, { depth: null, showHidden: true })).not.toContain(apiKey)
    // Reads on purpose are unaffected: the key still configures the provider.
    expect(provider.isConfigured()).toBe(true)
  })

  describe('an echo longer than the scan limit', () => {
    it.each([
      ['html', (text: string) => ({ html: text })],
      ['plain text', (text: string) => ({ html: '<p>x</p>', text })]
    ])('should be scrubbed whole when it echoes the %s body', async (_name, bodyOf) => {
      const body = 'reset code 998877 '.repeat(5_000)
      mockSend.mockResolvedValue({ data: null, error: { message: `rejected: ${body}` } })
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

      const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
        .send({ ...baseOptions, ...bodyOf(body) })
        .catch((error: unknown) => error)

      expect(String((caught as Error).message).includes('998877')).toBe(false)
      expect(loggedAll(warnSpy.mock.calls[0]).includes('998877')).toBe(false)
      warnSpy.mockRestore()
    })
  })
})

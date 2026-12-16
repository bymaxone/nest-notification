/**
 * @fileoverview Pins `NoOpEmailProvider`: it reports name `noop`, returns a `noop-` prefixed
 * message id, and logs only masked recipients, never the full address, subject or body.
 * @layer infrastructure
 */

/**
 * @fileoverview Pins `NoOpEmailProvider`: it reports name `noop`, returns a `noop-` prefixed
 * message id, and logs only masked recipients, never the full address, subject or body.
 * @layer infrastructure
 */

import { Logger } from '@nestjs/common'

import type { EmailSendOptions } from '../interfaces/email-provider.interface'

import { NoOpEmailProvider } from './no-op-email.provider'
import { loggedEvent, loggedText } from '../__tests__/logged'

const baseOptions: EmailSendOptions = {
  to: 'jane@acme.com',
  subject: 'Your code',
  html: '<p>Secret 123456</p>',
  text: 'Secret 123456'
}

describe('NoOpEmailProvider', () => {
  // Identity contract: the provider names itself "noop" and is always ready.
  it('should report name "noop" and be configured', () => {
    const provider = new NoOpEmailProvider()

    expect(provider.name).toBe('noop')
    expect(provider.isConfigured()).toBe(true)
  })

  // The synthetic message id must be recognizable as a no-op send.
  it('should return a messageId prefixed with "noop-"', async () => {
    const result = await new NoOpEmailProvider().send(baseOptions)

    expect(result.messageId).toMatch(/^noop-/)
  })

  // Security: the provider logs only a first-initial mask of the recipient — never
  // the full address, the subject, or the body. The subject is excluded too because a
  // consumer template can interpolate an OTP code into it, and the invariant is that a
  // code never reaches a log.
  it('should log the masked recipient, never the full address, subject or body', async () => {
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined)

    await new NoOpEmailProvider().send({ ...baseOptions, subject: 'Your code 123456' })

    expect(debugSpy).toHaveBeenCalledTimes(1)
    const logged = loggedText(debugSpy.mock.calls[0])
    expect(loggedEvent(debugSpy.mock.calls[0])).toBe('NOTIFICATION_NOOP_EMAIL')
    expect(logged).toContain('j***@acme.com')
    expect(logged).not.toContain('jane@acme.com')
    expect(logged).not.toContain('Your code 123456')
    expect(logged).not.toContain('Secret 123456')
  })

  // An array of recipients must each be masked and joined (covers the array branch).
  it('should mask and join multiple recipients in the log line', async () => {
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined)

    await new NoOpEmailProvider().send({ ...baseOptions, to: ['alice@x.com', 'bob@x.com'] })

    const logged = loggedText(debugSpy.mock.calls[0])
    expect(logged).toContain('a***@x.com,b***@x.com')
    expect(logged).not.toContain('alice@x.com')
  })

  // An address with no local part before its `@` is masked whole — the malformed
  // branch must not leak the address through the first-initial path.
  it('should fully redact an address with no local part', async () => {
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined)

    await new NoOpEmailProvider().send({ ...baseOptions, to: '@nope.com' })

    const logged = loggedText(debugSpy.mock.calls[0])
    expect(logged).toContain('to=***')
    expect(logged).not.toContain('@nope.com')
  })
})

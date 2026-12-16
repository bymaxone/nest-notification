/**
 * @fileoverview Holds EmailService to writing `durationMs` on the audit entry of a send that
 * reached the provider and `errorCode` on the entry of one that failed, and to never writing either
 * where it does not apply.
 * @layer application
 */

import { performance } from 'node:perf_hooks'

import {
  baseInput,
  makeAudit,
  makeOptions,
  makeProvider,
  makeRenderer
} from './__tests__/email-service.fixtures'
import { EmailService } from './email.service'

const build = (provider = makeProvider(), audit = makeAudit()): EmailService =>
  new EmailService(makeOptions(), provider, makeRenderer(), audit)

/** Reads of the clock: the provider call starts at 100 ms and ends at 142.9 ms. */
function clockAt(): jest.SpyInstance {
  return jest.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValue(142.9)
}

describe('EmailService audit entry timing', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('records the whole milliseconds the provider took on a sent entry, and no error code', async () => {
    const audit = makeAudit()
    clockAt()

    await build(makeProvider(), audit).send(baseInput)

    const entry = audit.create.mock.calls[0]?.[0]
    expect(entry?.verb).toBe('sent')
    expect(entry?.durationMs).toBe(42)
    expect(entry && 'errorCode' in entry).toBe(false)
  })

  it('records the duration and the library error code on a failed entry', async () => {
    const audit = makeAudit()
    const provider = makeProvider()
    provider.send.mockRejectedValueOnce(new Error('SMTP down'))
    clockAt()

    await expect(build(provider, audit).send(baseInput)).rejects.toMatchObject({
      code: 'notification.email_send_failed'
    })

    const entry = audit.create.mock.calls[0]?.[0]
    expect(entry).toMatchObject({
      verb: 'failed',
      durationMs: 42,
      errorCode: 'notification.email_send_failed'
    })
  })

  it('records both on a failed entry whose provider text is withheld', async () => {
    const audit = makeAudit()
    const provider = makeProvider()
    provider.send.mockRejectedValueOnce(new Error('550 5.7.1 rejected'))
    clockAt()

    await expect(
      build(provider, audit).send({ ...baseInput, publishProviderText: false })
    ).rejects.toMatchObject({ code: 'notification.email_send_failed' })

    expect(audit.create.mock.calls[0]?.[0]).toMatchObject({
      verb: 'failed',
      durationMs: 42,
      errorCode: 'notification.email_send_failed',
      deliveryStatus: 550
    })
  })

  it('never puts the provider text in the error code', async () => {
    const audit = makeAudit()
    const provider = makeProvider()
    provider.send.mockRejectedValueOnce(new Error('planted-provider-text'))

    await build(provider, audit)
      .send(baseInput)
      .catch(() => undefined)

    expect(audit.create.mock.calls[0]?.[0]?.errorCode).toBe('notification.email_send_failed')
  })
})

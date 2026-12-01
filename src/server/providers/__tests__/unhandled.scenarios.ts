/**
 * @fileoverview Scenarios of the email adapters that end with a promise the caller never awaits, run
 * by `scenariosForSuite` of `real-process.fixture` in a child process whose own `process` reports what ends
 * unhandled. Each resolves with how the send ended; none uses the test runner.
 * @layer test
 */

import { Logger } from '@nestjs/common'

import { fakePeer } from '../../__tests__/fake-peer'
import type { EmailSendOptions } from '../../interfaces/email-provider.interface'
import { ResendEmailProvider } from '../resend-email.provider'
import { SmtpEmailProvider } from '../smtp-email.provider'

const MESSAGE: EmailSendOptions = {
  to: 'jane@acme.com',
  from: 'noreply@acme.com',
  subject: 'Your code',
  html: '<p>hi</p>'
}
const REFUSED = { data: null, error: { name: 'validation_error', message: 'refused' } }
const SPECIES = Object.getOwnPropertyDescriptor(Promise, Symbol.species) as PropertyDescriptor

Logger.overrideLogger(false)

/** Gives the adapters an SDK whose send is `send`. */
function sdks(send: (payload: unknown, options?: unknown) => Promise<unknown>): void {
  const transport = { sendMail: send, close: (): void => undefined }
  fakePeer('nodemailer', { createTransport: (): typeof transport => transport })
  fakePeer('resend', {
    Resend: function Resend(): { emails: { send: typeof send } } {
      return { emails: { send } }
    }
  })
}

/** Sends once and reports `failed` or `sent`. */
async function outcomeOf(sent: Promise<unknown>): Promise<string> {
  try {
    await sent
    return 'sent'
  } catch {
    return 'failed'
  }
}

/** Resolves after `ms`. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Leaves `Promise[Symbol.species]` throwing, the way a host call can, and rejects as a refusing relay. */
function refuseWithThrowingSpecies(): Promise<never> {
  Object.defineProperty(Promise, Symbol.species, {
    configurable: true,
    get() {
      throw new Error('species broke')
    }
  })
  return Promise.reject(new Error('550 relay refused'))
}

/** An SMTP send to a refusing relay while `clearTimeout` throws. */
export async function smtpClearTimeoutThrows(): Promise<string> {
  sdks(() => Promise.reject(new Error('550 relay refused')))
  const real = globalThis.clearTimeout
  globalThis.clearTimeout = (): never => {
    throw new Error('clear broke')
  }
  try {
    // A short bound: the timer this send arms is never cleared, and fires into a settled promise.
    return await outcomeOf(new SmtpEmailProvider({ host: 'h', sendTimeoutMs: 20 }).send(MESSAGE))
  } finally {
    globalThis.clearTimeout = real
  }
}

/** A Resend send the API refused while removing the abort listener throws. */
export async function resendDetachThrows(): Promise<string> {
  sdks(() => Promise.resolve(REFUSED))
  const prototype = AbortSignal.prototype
  Object.defineProperty(prototype, 'removeEventListener', {
    configurable: true,
    value: (): never => {
      throw new Error('detach broke')
    }
  })
  try {
    return await outcomeOf(new ResendEmailProvider({ apiKey: 're_x' }).send(MESSAGE))
  } finally {
    Reflect.deleteProperty(prototype, 'removeEventListener')
  }
}

/** An SMTP send whose transport call leaves `Promise[Symbol.species]` throwing and then rejects. */
export async function smtpSpeciesThrows(): Promise<string> {
  sdks(refuseWithThrowingSpecies)
  const sent = new SmtpEmailProvider({ host: 'h' }).send(MESSAGE)
  try {
    return await outcomeOf(sent)
  } finally {
    Object.defineProperty(Promise, Symbol.species, SPECIES)
  }
}

/** A Resend send whose SDK call leaves `Promise[Symbol.species]` throwing and then rejects. */
export async function resendSpeciesThrows(): Promise<string> {
  sdks(refuseWithThrowingSpecies)
  const sent = new ResendEmailProvider({ apiKey: 're_x' }).send(MESSAGE)
  try {
    return await outcomeOf(sent)
  } finally {
    Object.defineProperty(Promise, Symbol.species, SPECIES)
  }
}

/** An SMTP send that times out at 10 ms, whose transport rejects 40 ms after that. */
export async function smtpLateRejection(): Promise<string> {
  sdks(() => pause(50).then(() => Promise.reject(new Error('late'))))
  const outcome = await outcomeOf(
    new SmtpEmailProvider({ host: 'h', sendTimeoutMs: 10 }).send(MESSAGE)
  )
  await pause(80)
  return outcome
}

/** A Resend send that times out at 20 ms, whose SDK call rejects at 80 ms. */
export async function resendLateRejection(): Promise<string> {
  sdks(() => pause(80).then(() => Promise.reject(new Error('late'))))
  const outcome = await outcomeOf(
    new ResendEmailProvider({ apiKey: 'k', timeoutMs: 20 }).send(MESSAGE)
  )
  await pause(110)
  return outcome
}

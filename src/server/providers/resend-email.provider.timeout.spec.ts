/**
 * @fileoverview Holds `ResendEmailProvider` to a bound on every send: a relay that never answers,
 * or answers and stalls, fails the call at `timeoutMs` instead of holding the request for as long
 * as the platform's own socket defaults allow. The send, failure and redaction specs live in
 * `resend-email.provider.spec.ts`.
 * @layer infrastructure
 */

import { getEventListeners } from 'node:events'

import { Logger } from '@nestjs/common'

import type { EmailSendOptions } from '../interfaces/email-provider.interface'

import { scenariosForSuite } from '../__tests__/real-process.fixture'

import { ResendEmailProvider } from './resend-email.provider'
import { loggedAll } from '../__tests__/logged'

const mockSend = jest.fn()
const mockResendCtor = jest.fn()

jest.mock('resend', () => ({ __esModule: true, Resend: mockResendCtor }), { virtual: true })

const baseOptions: EmailSendOptions = {
  to: 'jane@acme.com',
  from: 'noreply@acme.com',
  subject: 'Your code',
  html: '<p>Secret 123456</p>'
}

/** A send that settles only when it is aborted, the way the SDK's fetch does. */
function abortable(): (payload: unknown, options?: { signal?: AbortSignal }) => Promise<never> {
  return (_payload, options) =>
    new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => {
        reject(new Error('The operation was aborted due to timeout'))
      })
    })
}

describe('ResendEmailProvider timeout', () => {
  beforeEach(() => {
    jest.restoreAllMocks()
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    mockResendCtor.mockImplementation(() => ({ emails: { send: mockSend } }))
    mockSend.mockReset()
    mockSend.mockResolvedValue({ data: { id: 'msg_123' }, error: null })
  })

  it('should fail a send that never answers at the bound', async () => {
    mockSend.mockImplementation(() => new Promise(() => undefined))
    const provider = new ResendEmailProvider({ apiKey: 'k', timeoutMs: 50 })

    // A send that never answers settles only because the bound fired: the call returning at all, with
    // the fixed reason, is the proof, and no stopwatch is needed.
    await expect(provider.send(baseOptions)).rejects.toThrow(
      'Resend send failed: Resend request timed out after 50 ms'
    )
  })

  it('should pass the SDK a signal that aborts at the bound', async () => {
    mockSend.mockImplementation(abortable())
    const provider = new ResendEmailProvider({ apiKey: 'k', timeoutMs: 40 })

    await expect(provider.send(baseOptions)).rejects.toThrow(/timed out after 40 ms/)

    const signal = (mockSend.mock.calls[0]?.[1] as { signal: AbortSignal }).signal
    expect(signal.aborted).toBe(true)
  })

  // A client that aborts on the signal rejects with its own error; the provider names the cause.
  it('should report the bound, not the SDK abort error, when the SDK aborts first', async () => {
    mockSend.mockImplementation(abortable())

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k', timeoutMs: 30 })
      .send(baseOptions)
      .catch((error: unknown) => error)

    expect(String((caught as Error).message)).toBe(
      'Resend send failed: Resend request timed out after 30 ms'
    )
  })

  it('should not delay or alter a send that answers in time', async () => {
    const provider = new ResendEmailProvider({ apiKey: 'k', timeoutMs: 5_000 })

    await expect(provider.send(baseOptions)).resolves.toEqual({ messageId: 'msg_123' })
  })

  it('should default the bound to 15 seconds', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')

    await new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)

    expect(timeout).toHaveBeenCalledWith(15_000)
  })

  // The check is made when the provider is built, so a change to the host's options object
  // afterwards must not reach a send.
  it('should keep the bound it was built with when the options object changes', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    const options = { apiKey: 'k', timeoutMs: 2_500 }
    const provider = new ResendEmailProvider(options)
    options.timeoutMs = 3_000_000_000

    await provider.send(baseOptions)

    expect(timeout).toHaveBeenCalledWith(2_500)
  })

  // The bound that passed the check is the bound that is used, even for an option that answers
  // differently on a second read.
  it('should use the bound that was validated when the option answers differently after', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    let reads = 0
    const options = { apiKey: 'k' }
    Object.defineProperty(options, 'timeoutMs', {
      enumerable: true,
      get: () => {
        reads += 1
        return reads === 1 ? 2_500 : 3_000_000_000
      }
    })

    await new ResendEmailProvider(options).send(baseOptions)

    expect(timeout).toHaveBeenCalledWith(2_500)
  })

  // A class whose options are getters on the prototype is read like a plain object, once.
  it('should keep the options a class instance supplies from its prototype', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    class ResendOptions {
      get apiKey(): string {
        return 'k'
      }
      get timeoutMs(): number {
        return 2_500
      }
    }
    const provider = new ResendEmailProvider(new ResendOptions())

    expect(provider.isConfigured()).toBe(true)
    await provider.send(baseOptions)

    expect(timeout).toHaveBeenCalledWith(2_500)
  })

  it.each([null, 'x', 5, true, []])('should refuse %p as the options', (value) => {
    expect(() => new ResendEmailProvider(value as never)).toThrow(
      'ResendEmailProvider: options must be an object'
    )
  })

  // A key that reads as undefined or null is not set and takes the default.
  it.each([undefined, null])(
    'should use the default bound for a timeoutMs of %p',
    async (value) => {
      const timeout = jest.spyOn(AbortSignal, 'timeout')

      await new ResendEmailProvider({ apiKey: 'k', timeoutMs: value } as never).send(baseOptions)

      expect(timeout).toHaveBeenCalledWith(15_000)
    }
  )

  it.each([undefined, null])('should not be configured when the apiKey is %p', (apiKey) => {
    expect(new ResendEmailProvider({ apiKey } as never).isConfigured()).toBe(false)
  })

  it('should apply the configured bound to every send', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    const provider = new ResendEmailProvider({ apiKey: 'k', timeoutMs: 2_500 })

    await provider.send(baseOptions)
    await provider.send(baseOptions)

    expect(timeout.mock.calls).toEqual([[2_500], [2_500]])
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31, '5000'])(
    'should refuse a timeoutMs of %p',
    (timeoutMs) => {
      expect(
        () => new ResendEmailProvider({ apiKey: 'k', timeoutMs: timeoutMs as unknown as number })
      ).toThrow('ResendEmailProvider: timeoutMs must be a positive integer of at most 2147483647')
    }
  )

  // The SDK promise outlives the call that gave up on it; that its late rejection stays handled is
  // asserted in a child process, below.
  it('should fail at the bound when the SDK rejects after it', async () => {
    mockSend.mockImplementation(
      () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('late')), 80))
    )

    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    try {
      const sending = expect(
        new ResendEmailProvider({ apiKey: 'k', timeoutMs: 20 }).send(baseOptions)
      ).rejects.toThrow(/timed out/)
      await jest.advanceTimersByTimeAsync(20)
      await sending
      // The late rejection lands inside this test, not in the next one.
      await jest.advanceTimersByTimeAsync(130)
    } finally {
      jest.useRealTimers()
    }
  })

  it('should keep the key and the body out of the timeout failure and its log line', async () => {
    mockSend.mockImplementation(() => new Promise(() => undefined))
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const caught: unknown = await new ResendEmailProvider({ apiKey: 're_SECRETKEY', timeoutMs: 20 })
      .send(baseOptions)
      .catch((error: unknown) => error)

    expect(String((caught as Error).message)).not.toMatch(/re_SECRETKEY|123456/)
    expect(loggedAll(warn.mock.calls[0])).toContain(
      'Resend send failed: Resend request timed out after 20 ms'
    )
  })

  // Node clamps a longer timer to 1 ms (TimeoutOverflowWarning), so 2^31 would abort at once.
  it('should accept the largest bound a timer holds and pass it through unchanged', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')

    await new ResendEmailProvider({ apiKey: 'k', timeoutMs: 2_147_483_647 }).send(baseOptions)

    expect(timeout).toHaveBeenCalledWith(2_147_483_647)
  })

  it('should leave no abort listener behind after a send that answers in time', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')

    await new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions)

    const signal = timeout.mock.results[0]?.value as AbortSignal
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  it('should leave no abort listener behind after a send the SDK rejects', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    mockSend.mockRejectedValue(new Error('rate limited'))

    await new ResendEmailProvider({ apiKey: 'k' }).send(baseOptions).catch(() => undefined)

    const signal = timeout.mock.results[0]?.value as AbortSignal
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  // The listener that raced the SDK goes when it fires, for a call that never settles as well.
  it('should leave no abort listener behind after a send that timed out', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout')
    mockSend.mockImplementation(() => new Promise(() => undefined))

    await new ResendEmailProvider({ apiKey: 'k', timeoutMs: 20 })
      .send(baseOptions)
      .catch(() => undefined)

    const signal = timeout.mock.results[0]?.value as AbortSignal
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  it('should accept a bound of one millisecond', () => {
    expect(() => new ResendEmailProvider({ apiKey: 'k', timeoutMs: 1 })).not.toThrow()
  })
})

describe('ResendEmailProvider failure codes', () => {
  beforeEach(() => {
    jest.restoreAllMocks()
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    mockResendCtor.mockImplementation(() => ({ emails: { send: mockSend } }))
    mockSend.mockReset()
  })

  // The status the service answers with is read off this code, so the provider has to set it.
  it('should carry ETIMEDOUT on a send that timed out', async () => {
    mockSend.mockImplementation(() => new Promise(() => undefined))

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k', timeoutMs: 20 })
      .send(baseOptions)
      .catch((error: unknown) => error)

    expect((caught as { code?: string }).code).toBe('ETIMEDOUT')
  })

  // A request that could not be made and an HTTP 5xx both mean the API is unavailable.
  it.each([
    [
      'a request that could not be made',
      {
        name: 'application_error',
        statusCode: null,
        message: 'Unable to fetch data. The request could not be resolved.'
      }
    ],
    ['an HTTP 503', { name: 'service_unavailable', message: 'down', statusCode: 503 }],
    ['an HTTP 500', { name: 'internal_server_error', message: 'oops', statusCode: 500 }],
    // A 429 is the API asking to be called later, so it carries the code a 5xx does.
    ['an HTTP 429', { name: 'rate_limit_exceeded', message: 'Too many requests.', statusCode: 429 }]
  ])('should carry EUNAVAILABLE for %s', async (_name, error) => {
    mockSend.mockResolvedValue({ data: null, error })

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)

    expect((caught as { code?: string }).code).toBe('EUNAVAILABLE')
  })

  it.each([
    ['a validation error', { name: 'validation_error', message: 'bad from', statusCode: 422 }],
    ['an authentication failure', { name: 'missing_api_key', message: 'no key', statusCode: 401 }],
    ['a status next below the rate limit', { name: 'x', message: 'x', statusCode: 428 }],
    ['a status next above the rate limit', { name: 'x', message: 'x', statusCode: 430 }]
  ])('should carry no availability code for %s', async (_name, error) => {
    mockSend.mockResolvedValue({ data: null, error })

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)

    expect((caught as { code?: string }).code).toBeUndefined()
  })

  it('should carry the code of a network error the SDK rejects with', async () => {
    mockSend.mockRejectedValue(Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' }))

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)

    expect((caught as { code?: string }).code).toBe('ECONNREFUSED')
  })

  it('should not carry an arbitrary code, only a short token', async () => {
    mockSend.mockRejectedValue(Object.assign(new Error('x'), { code: 'user jane@acme.com 998877' }))

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)

    expect((caught as { code?: string }).code).toBeUndefined()
  })

  it('should carry no code when reading the SDK error object throws', async () => {
    const hostile = {
      message: 'x',
      get statusCode(): number {
        throw new Error('nope')
      }
    }
    mockSend.mockResolvedValue({ data: null, error: hostile })

    const caught: unknown = await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)

    expect((caught as { code?: string }).code).toBeUndefined()
  })

  it.each([
    [
      'an application_error that carries a status',
      { name: 'application_error', statusCode: 400, message: 'x' }
    ],
    [
      'a null status on another kind of error',
      { name: 'validation_error', statusCode: null, message: 'x' }
    ]
  ])('should carry no availability code for %s', async (_name, error) => {
    mockSend.mockResolvedValue({ data: null, error })

    const caught = (await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)) as Error

    expect(Object.prototype.hasOwnProperty.call(caught, 'code')).toBe(false)
  })

  it('should not add a code property when there is no code', async () => {
    mockSend.mockRejectedValue(new Error('rate limited'))

    const caught = (await new ResendEmailProvider({ apiKey: 'k' })
      .send(baseOptions)
      .catch((thrown: unknown) => thrown)) as Error

    expect(Object.prototype.hasOwnProperty.call(caught, 'code')).toBe(false)
  })
})

// A test worker's `process` is a copy the runner made, and a rejection never reaches a listener
// added to it: whether one ends unhandled is observed in a child process.
describe('ResendEmailProvider.send when the SDK rejects after the bound (child process)', () => {
  const batch = scenariosForSuite('src/server/providers/__tests__/unhandled.scenarios.ts', [
    { name: 'resendLateRejection' }
  ])

  it('should leave the late rejection handled', () => {
    expect(batch.outcome('resendLateRejection')).toStrictEqual({
      outcome: 'failed',
      unhandled: []
    })
  })
})

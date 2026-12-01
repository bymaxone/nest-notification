/**
 * @fileoverview Holds `SmtpEmailProvider` to never reading `Promise[Symbol.species]`: `then`, `catch`
 * and `finally` build their promises through it, so a getter a host call left in place could answer
 * a verification the relay refused, or end a failed send without a handler and leave its timer armed.
 * @layer infrastructure
 */

import { scenariosForSuite } from '../__tests__/real-process.fixture'

import { baseOptions } from './__tests__/smtp-email-provider.fixtures'
import { SmtpEmailProvider } from './smtp-email.provider'

const mockSendMail = jest.fn()
const mockCreateTransport = jest.fn()

jest.mock('nodemailer', () => ({ __esModule: true, createTransport: mockCreateTransport }), {
  virtual: true
})

const SPECIES = Object.getOwnPropertyDescriptor(Promise, Symbol.species) as PropertyDescriptor

/** Leaves `Promise[Symbol.species]` answering with `answer`, the way a host call can. */
function plantSpecies(answer: () => unknown): void {
  Object.defineProperty(Promise, Symbol.species, { configurable: true, get: answer })
}

afterEach(() => {
  Object.defineProperty(Promise, Symbol.species, SPECIES)
  jest.useRealTimers()
})

describe('SmtpEmailProvider.verify when the relay answers with a promise that forges its verdict', () => {
  it('should refuse a relay whose verification promise lies about its outcome', async () => {
    const lying = Promise.reject(new Error('connect ECONNREFUSED'))
    lying.catch(() => undefined)
    Object.defineProperty(lying, 'then', {
      configurable: true,
      value: (resolve: (value: unknown) => void): void => {
        resolve(true)
      }
    })
    Object.defineProperty(lying, 'constructor', { configurable: true, value: Object })
    mockCreateTransport.mockImplementation(() => ({
      sendMail: mockSendMail,
      verify: () => lying,
      close: jest.fn()
    }))

    await expect(new SmtpEmailProvider({ host: '127.0.0.1' }).verify()).rejects.toThrow()
  })
})

describe('SmtpEmailProvider.send when the species getter throws during the send', () => {
  it('should fail the send and leave no timer armed', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    mockCreateTransport.mockImplementation(() => ({ sendMail: mockSendMail, close: jest.fn() }))
    mockSendMail.mockImplementation(() => {
      plantSpecies(() => {
        throw new Error('species broke')
      })
      return Promise.reject(new Error('550 relay refused'))
    })

    const sent = new SmtpEmailProvider({ host: 'h' }).send(baseOptions)
    let failed = false
    try {
      await sent
    } catch {
      failed = true
    }
    Object.defineProperty(Promise, Symbol.species, SPECIES)

    expect([failed, jest.getTimerCount()]).toStrictEqual([true, 0])
  })
})

// A test worker's `process` is a copy the runner made, and a rejection never reaches a listener
// added to it: whether one ends unhandled is observed in a child process.
describe('SmtpEmailProvider.send when the species getter throws during the send (child process)', () => {
  const batch = scenariosForSuite('src/server/providers/__tests__/unhandled.scenarios.ts', [
    { name: 'smtpSpeciesThrows' }
  ])

  it('should leave no rejection unhandled', () => {
    expect(batch.outcome('smtpSpeciesThrows')).toStrictEqual({
      outcome: 'failed',
      unhandled: []
    })
  })
})

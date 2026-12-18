/**
 * @fileoverview Holds the construction warning for a transport whose certificate check is off: the
 * two ways the check is off warn, every other setting is silent, the entry carries no host and no
 * credential, and a warning never refuses the construction.
 * @layer infrastructure
 */

import { Logger } from '@nestjs/common'

import { SmtpEmailProvider } from './smtp-email.provider'
import { TLS_OFF_WARNING, warnTlsVerificationOff } from './smtp-tls-warning'

const ENV_NAME = 'NODE_TLS_REJECT_UNAUTHORIZED'
const SECRET_HOST = 'relay-host.secret.example'
const SECRET_PASS = 'planted-password-0123'
const ENTRY = { event: 'NOTIFICATION_SMTP_TLS_OFF', message: TLS_OFF_WARNING }

function warned(
  tls: { rejectUnauthorized?: boolean } | undefined,
  env: string | undefined
): unknown[] {
  const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  warnTlsVerificationOff(new Logger('Test'), tls, env === undefined ? {} : { [ENV_NAME]: env })
  return warn.mock.calls.map(([entry]) => entry)
}

describe('warnTlsVerificationOff', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    ['nothing set', undefined, undefined, []],
    ['verification on, env off', { rejectUnauthorized: true }, '0', []],
    ['verification on, env unset', { rejectUnauthorized: true }, undefined, []],
    ['verification left to Node, env 1', {}, '1', []],
    ['verification left to Node, env empty', {}, '', []],
    ['verification left to Node, env false', {}, 'false', []],
    ['verification off by the option', { rejectUnauthorized: false }, undefined, [ENTRY]],
    ['verification off by the option and the env', { rejectUnauthorized: false }, '0', [ENTRY]],
    ['verification left to Node, env 0', {}, '0', [ENTRY]],
    ['no tls option, env 0', undefined, '0', [ENTRY]]
  ])('should judge %s', (_name, tls, env, expected) => {
    expect(warned(tls, env)).toStrictEqual(expected)
  })

  it('should read the process environment when none is given', () => {
    const saved = process.env[ENV_NAME]
    process.env[ENV_NAME] = '0'
    try {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      warnTlsVerificationOff(new Logger('Test'), undefined)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      if (saved === undefined) {
        delete process.env[ENV_NAME]
      } else {
        process.env[ENV_NAME] = saved
      }
    }
  })

  it('should name the condition and carry no host and no credential', () => {
    expect(TLS_OFF_WARNING).toBe('[SMTP_TLS_OFF] TLS verification is off')
  })
})

describe('SmtpEmailProvider construction', () => {
  const saved = process.env[ENV_NAME]
  afterEach(() => {
    jest.restoreAllMocks()
    if (saved === undefined) {
      delete process.env[ENV_NAME]
    } else {
      process.env[ENV_NAME] = saved
    }
  })

  function build(tls?: { rejectUnauthorized?: boolean }): unknown[] {
    const spy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const provider = new SmtpEmailProvider({
      host: SECRET_HOST,
      credentials: { user: 'u', pass: SECRET_PASS },
      ...(tls === undefined ? {} : { tls })
    })
    expect(provider.isConfigured()).toBe(true)
    return spy.mock.calls.map(([entry]) => entry)
  }

  it('should warn once, in fixed words, when the option turns verification off', () => {
    delete process.env[ENV_NAME]
    const entries = build({ rejectUnauthorized: false })
    expect(entries).toStrictEqual([ENTRY])
    expect(JSON.stringify(entries)).not.toContain(SECRET_HOST)
    expect(JSON.stringify(entries)).not.toContain(SECRET_PASS)
  })

  it('should warn once when the environment turns verification off and the option is unset', () => {
    process.env[ENV_NAME] = '0'
    expect(build()).toStrictEqual([ENTRY])
  })

  it('should stay silent with verification on', () => {
    process.env[ENV_NAME] = '0'
    expect(build({ rejectUnauthorized: true })).toStrictEqual([])
    delete process.env[ENV_NAME]
    expect(build()).toStrictEqual([])
  })
})

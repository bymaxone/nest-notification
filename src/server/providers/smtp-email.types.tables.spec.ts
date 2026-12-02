/**
 * @fileoverview Pins the SMTP key lists by exact value. A mutation run does not change a member of
 * an `as const` list, so only an assertion on the whole value keeps each entry in place.
 * @layer server
 */

import {
  SMTP_CREDENTIAL_KEYS,
  SMTP_OPTION_KEYS,
  SMTP_TLS_KEYS,
  SMTP_WEAKER_WHEN_UNSET
} from './smtp-email.types'

describe('SMTP key lists', () => {
  // Each list names the keys the provider reads, in order; a dropped key is silently ignored.
  it('should list exactly the option keys', () => {
    expect(SMTP_OPTION_KEYS).toStrictEqual([
      'host',
      'port',
      'secure',
      'requireTls',
      'credentials',
      'tls',
      'connectionTimeout',
      'greetingTimeout',
      'socketTimeout',
      'sendTimeoutMs',
      'pool'
    ])
  })

  it('should list exactly the credential keys', () => {
    expect(SMTP_CREDENTIAL_KEYS).toStrictEqual(['user', 'pass'])
  })

  it('should list exactly the TLS keys', () => {
    expect(SMTP_TLS_KEYS).toStrictEqual([
      'rejectUnauthorized',
      'servername',
      'ca',
      'minVersion',
      'maxVersion',
      'ciphers',
      'checkServerIdentity',
      'cert',
      'key',
      'passphrase',
      'pfx'
    ])
  })

  // A key missing here lets a null for it start an unauthenticated or unsecured session.
  it('should list exactly the options whose unset default is the weaker posture', () => {
    expect(SMTP_WEAKER_WHEN_UNSET).toStrictEqual(['secure', 'requireTls', 'credentials'])
  })
})

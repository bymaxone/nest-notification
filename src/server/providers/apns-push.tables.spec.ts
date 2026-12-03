/**
 * @fileoverview Pins `APNS_OPTION_KEYS` and `HOSTS` by exact value. A mutation run does not change
 * a member of an `as const` table, so only an assertion on the whole value keeps each entry in
 * place.
 * @layer infrastructure
 */

import { APNS_OPTION_KEYS, HOSTS } from './apns-push.provider'

describe('APNs provider tables', () => {
  // The option fields read by name from the host object; a dropped one is never read.
  it('should list exactly the APNs option fields', () => {
    expect(APNS_OPTION_KEYS).toStrictEqual([
      'teamId',
      'keyId',
      'privateKey',
      'topic',
      'environment',
      'timeoutMs',
      'concurrency',
      'connect'
    ])
  })

  // The two endpoints a token is sent to, one per environment.
  it('should map each environment to its Apple host', () => {
    expect(HOSTS).toStrictEqual({
      production: 'https://api.push.apple.com',
      sandbox: 'https://api.sandbox.push.apple.com'
    })
  })
})

/**
 * @fileoverview Pins `FCM_OPTION_KEYS` by exact value. A mutation run does not change a member of
 * an `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer infrastructure
 */

import { FCM_OPTION_KEYS } from './fcm-push.provider'

describe('FCM provider tables', () => {
  // The option fields read by name from the host object; a dropped one is never read.
  it('should list exactly the FCM option fields', () => {
    expect(FCM_OPTION_KEYS).toStrictEqual([
      'projectId',
      'clientEmail',
      'privateKey',
      'timeoutMs',
      'concurrency',
      'fetch'
    ])
  })
})

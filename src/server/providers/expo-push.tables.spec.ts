/**
 * @fileoverview Pins `EXPO_OPTION_KEYS` by exact value. A mutation run does not change a member of
 * an `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer infrastructure
 */

import { EXPO_OPTION_KEYS } from './expo-push.provider'

describe('Expo provider tables', () => {
  // The option fields read by name from the host object; a dropped one is never read.
  it('should list exactly the Expo option fields', () => {
    expect(EXPO_OPTION_KEYS).toStrictEqual(['accessToken', 'timeoutMs', 'fetch'])
  })
})

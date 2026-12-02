/**
 * @fileoverview Pins `RESEND_OPTION_KEYS` by exact value. A mutation run does not change a member
 * of an `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer infrastructure
 */

import { RESEND_OPTION_KEYS } from './resend-email.provider'

describe('Resend provider tables', () => {
  // The option fields read by name from the host object; a dropped one is never read.
  it('should list exactly the Resend option fields', () => {
    expect(RESEND_OPTION_KEYS).toStrictEqual(['apiKey', 'timeoutMs'])
  })
})

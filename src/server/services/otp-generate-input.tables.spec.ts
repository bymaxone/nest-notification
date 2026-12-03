/**
 * @fileoverview Pins `GENERATE_KEYS`, `VERIFY_KEYS` and `REF_KEYS` by exact value. A mutation run
 * does not change a member of an `as const` table, so only an assertion on the whole value keeps
 * each entry in place.
 * @layer domain
 */

import { GENERATE_KEYS, REF_KEYS, VERIFY_KEYS } from './otp-generate-input'

describe('OTP input key tables', () => {
  // The generate input fields, read by name.
  it('should list exactly the generate input fields', () => {
    expect(GENERATE_KEYS).toStrictEqual([
      'tenantId',
      'recipient',
      'purpose',
      'userId',
      'deliverVia',
      'emailTemplate',
      'emailData',
      'locale'
    ])
  })

  // The verify input fields, read by name.
  it('should list exactly the verify input fields', () => {
    expect(VERIFY_KEYS).toStrictEqual(['tenantId', 'recipient', 'purpose', 'userId', 'code'])
  })

  // The consume and status input fields, read by name.
  it('should list exactly the reference fields', () => {
    expect(REF_KEYS).toStrictEqual(['tenantId', 'recipient', 'purpose', 'userId'])
  })
})

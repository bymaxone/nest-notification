/**
 * @fileoverview Pins `DISPATCH_KEYS` and `OTP_PAYLOAD_KEYS` by exact value. A mutation run does not
 * change a member of an `as const` table, so only an assertion on the whole value keeps each entry
 * in place.
 * @layer application
 */

import { DISPATCH_KEYS, OTP_PAYLOAD_KEYS } from './notification.service'

describe('dispatch key tables', () => {
  // The fields of a dispatch request, read by name.
  it('should list exactly the dispatch request fields', () => {
    expect(DISPATCH_KEYS).toStrictEqual(['channel', 'tenantId', 'payload'])
  })

  // The fields of an OTP payload, read by name.
  it('should list exactly the OTP payload fields', () => {
    expect(OTP_PAYLOAD_KEYS).toStrictEqual([
      'action',
      'recipient',
      'purpose',
      'userId',
      'code',
      'deliverVia',
      'emailTemplate',
      'emailData',
      'locale'
    ])
  })
})

/**
 * @fileoverview Pins `DISPATCH_EMAIL_KEYS` by exact value. A mutation run does not change a member
 * of an `as const` list, so only an assertion on the whole value keeps each entry in place.
 * @layer server
 */

import { DISPATCH_EMAIL_KEYS } from './dispatch-email-keys'

describe('DISPATCH_EMAIL_KEYS', () => {
  // Every field of an email dispatch payload, in order: a dropped key is silently never read.
  it('should list exactly the dispatch payload fields', () => {
    expect(DISPATCH_EMAIL_KEYS).toStrictEqual([
      'to',
      'template',
      'data',
      'locale',
      'subject',
      'html',
      'text',
      'from',
      'fromName',
      'replyTo',
      'tags',
      'userId',
      'preference'
    ])
  })
})

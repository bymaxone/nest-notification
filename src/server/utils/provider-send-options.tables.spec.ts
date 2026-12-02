/**
 * @fileoverview Pins `SEND_OPTION_KEYS` by exact value. A mutation run does not change a member of
 * an `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer utils
 */

import { SEND_OPTION_KEYS } from './provider-send-options'

describe('send option key table', () => {
  // The message fields an adapter receives, read by name.
  it('should list exactly the send option fields', () => {
    expect(SEND_OPTION_KEYS).toStrictEqual([
      'to',
      'from',
      'fromName',
      'subject',
      'html',
      'text',
      'replyTo',
      'cc',
      'bcc',
      'tags',
      'headers',
      'attachments',
      'redactValues',
      'publishProviderText'
    ])
  })
})

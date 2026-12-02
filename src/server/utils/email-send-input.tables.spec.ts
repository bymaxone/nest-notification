/**
 * @fileoverview Pins `TAG_KEYS` and `ATTACHMENT_KEYS` by exact value. A mutation run does not
 * change a member of an `as const` list, so only an assertion on the whole value keeps each
 * entry in place.
 * @layer server
 */

import { ATTACHMENT_KEYS, TAG_KEYS } from './email-send-input'

describe('email send input key lists', () => {
  it('should list exactly the tag fields', () => {
    expect(TAG_KEYS).toStrictEqual(['name', 'value'])
  })

  it('should list exactly the attachment fields', () => {
    expect(ATTACHMENT_KEYS).toStrictEqual([
      'filename',
      'content',
      'contentType',
      'cid',
      'contentDisposition'
    ])
  })
})

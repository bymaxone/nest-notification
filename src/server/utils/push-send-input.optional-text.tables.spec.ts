/**
 * @fileoverview Pins `OPTIONAL_TEXT` by exact value. A mutation run does not change a member of an
 * `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer utils
 */

import { OPTIONAL_TEXT } from './push-send-input'

describe('push optional text table', () => {
  // The optional text fields, in the order they are checked.
  it('should list exactly the optional text fields in order', () => {
    expect(OPTIONAL_TEXT).toStrictEqual([
      'imageUrl',
      'sound',
      'channelId',
      'subtitle',
      'categoryId',
      'collapseKey',
      'threadId'
    ])
  })
})

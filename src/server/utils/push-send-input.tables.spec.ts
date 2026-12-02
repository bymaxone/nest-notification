/**
 * @fileoverview Pins `PUSH_KEYS` by exact value. A mutation run does not change a member of an
 * `as const` list, so only an assertion on the whole value keeps each entry in place.
 * @layer server
 */

import { PUSH_KEYS } from './push-send-input'

describe('PUSH_KEYS', () => {
  // Every field of a push send, in order: a dropped key is silently never read.
  it('should list exactly the push fields', () => {
    expect(PUSH_KEYS).toStrictEqual([
      'tokens',
      'title',
      'body',
      'data',
      'imageUrl',
      'sound',
      'badge',
      'ttlSeconds',
      'priority',
      'channelId',
      'subtitle',
      'categoryId',
      'collapseKey',
      'threadId',
      'mutableContent',
      'contentAvailable'
    ])
  })
})

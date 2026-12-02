/**
 * @fileoverview Pins `VALID_CODE_TYPES` by exact value. A mutation run does not change a member
 * of an `as const` list, so only an assertion on the whole value keeps each entry in place.
 * @layer server
 */

import { VALID_CODE_TYPES } from './default-options'

describe('VALID_CODE_TYPES', () => {
  // The accepted code types, in order: a dropped, renamed or added one changes what a consumer
  // may configure.
  it('should be exactly the three code types', () => {
    expect(VALID_CODE_TYPES).toStrictEqual(['numeric', 'alpha', 'alphanumeric'])
  })
})

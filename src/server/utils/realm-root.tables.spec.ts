/**
 * @fileoverview Pins `DESCRIPTOR_FIELDS` by exact value. A mutation run does not change a member of
 * an `as const` table, so only an assertion on the whole value keeps each entry in place.
 * @layer infrastructure
 */

import { DESCRIPTOR_FIELDS } from './realm-root'

describe('realm root table', () => {
  // The descriptor fields compared, in the order the freeze flag's position is counted.
  it('should list exactly the descriptor fields in order', () => {
    expect(DESCRIPTOR_FIELDS).toStrictEqual(['value', 'get', 'set', 'writable', 'enumerable'])
  })
})

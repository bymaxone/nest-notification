/**
 * @fileoverview What `idOfCursor` accepts, and how much work it does on what it refuses.
 * @layer test
 */

import { assertItemId, cursorOf, idOfCursor, isItemId } from './inbox-cursor'

/** An id at its bound: the longest cursor there is. */
const LONGEST_ID = '~'.repeat(128)

const read = (cursor: unknown): string | undefined => idOfCursor('t', 'u', cursor)

afterEach(() => {
  jest.restoreAllMocks()
})

describe('idOfCursor', () => {
  it('reads back the longest cursor there is', () => {
    const longest = cursorOf('t', 'u', LONGEST_ID)

    expect(longest).toHaveLength(214)
    expect(read(longest)).toBe(LONGEST_ID)
  })

  // The caller chooses the length, so it is bounded before anything is allocated from it.
  it.each([[215], [1_000_000]])('refuses %p characters without decoding them', (length) => {
    const cursor = 'A'.repeat(length)
    const decode = jest.spyOn(Buffer, 'from')

    expect(read(cursor)).toBeUndefined()
    expect(decode).not.toHaveBeenCalled()
  })

  it.each([
    ['a number', 5],
    ['a list', ['a']],
    ['nothing', null],
    ['an empty text', ''],
    ['text outside base64url', 'a b'],
    ['text nobody issued', Buffer.from('x'.repeat(40)).toString('base64url')],
    ['an issued cursor with padding', `${cursorOf('t', 'u', 'id-1')}=`],
    ['the cursor of another tenant', cursorOf('other', 'u', 'id-1')],
    ['the cursor of another user', cursorOf('t', 'other', 'id-1')],
    ['an empty id', cursorOf('t', 'u', '')],
    ['an id of 129 characters', cursorOf('t', 'u', 'a'.repeat(129))],
    ['an id outside ASCII', cursorOf('t', 'u', '\u00e9')]
  ])('refuses %s', (_title, cursor) => {
    expect(read(cursor)).toBeUndefined()
  })
})

describe('isItemId', () => {
  it.each([[' '], ['~'], ['a b'], ['a'.repeat(128)]])('accepts %p', (id) => {
    expect(isItemId(id)).toBe(true)
  })

  // Printable ASCII sorts the same by code unit and by byte, so every store agrees on the order.
  it.each([
    ['nothing', ''],
    ['129 characters', 'a'.repeat(129)],
    ['a control character', '\u001f'],
    ['a line break', 'a\n'],
    ['a delete', '\u007f'],
    ['a letter outside ASCII first', '\u00e9a'],
    ['a letter outside ASCII last', 'a\u00e9'],
    ['a supplementary character', '\u{10000}'],
    ['a number', 5]
  ])('refuses %s', (_title, id) => {
    expect(isItemId(id)).toBe(false)
  })
})

describe('assertItemId', () => {
  it('says what an id is when it refuses one', () => {
    expect(() => assertItemId('')).toThrow(
      new TypeError('An inbox item id is 1 to 128 printable ASCII characters')
    )
  })
})

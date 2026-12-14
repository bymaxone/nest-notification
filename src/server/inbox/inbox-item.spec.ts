/**
 * @fileoverview The rules of what `publish` stores, and the ids it gives.
 * @layer test
 */

import type { NotificationException } from '../errors/notification-exception'
import { contentOf, newItemId, newView } from './inbox-item'

const VALID = { type: 'order.shipped', title: 'Shipped' }

/** The code and field an input is refused with, or `null` when it is not. */
function refusal(input: object): unknown {
  try {
    contentOf(input)
  } catch (error) {
    const body = (error as NotificationException).getResponse() as {
      error: { code: string; details: unknown }
    }
    return { code: body.error.code, details: body.error.details }
  }
  return null
}

const invalid = (field: string): object => ({
  code: 'notification.inbox_invalid_item',
  details: { field }
})

describe('newItemId', () => {
  it('is 32 hex characters that start with the creation time', () => {
    const id = newItemId(1_000_000_000_000)

    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(id.slice(0, 12)).toBe('00e8d4a51000')
  })

  it('sorts by creation and does not repeat within one millisecond', () => {
    expect(newItemId(255) < newItemId(256)).toBe(true)
    expect(new Set(Array.from({ length: 50 }, () => newItemId(1))).size).toBe(50)
  })
})

describe('contentOf', () => {
  it('keeps what was given and leaves out what was not', () => {
    expect(contentOf({ ...VALID, extra: 1 })).toStrictEqual({ ...VALID })
    expect(
      contentOf({ ...VALID, body: '', target: { kind: 'route', path: '/a', extra: 1 } })
    ).toStrictEqual({ ...VALID, body: '', target: { kind: 'route', path: '/a' } })
    expect(contentOf({ ...VALID, target: { kind: 'none', path: '/a' } })).toStrictEqual({
      ...VALID,
      target: { kind: 'none' }
    })
  })

  it('takes each text at its longest', () => {
    const input = {
      type: `a0_.-${'z'.repeat(59)}`,
      title: 't'.repeat(200),
      body: 'b'.repeat(1000),
      target: { kind: 'route', path: `/${'p'.repeat(511)}` }
    }

    expect(contentOf(input)).toStrictEqual(input)
  })

  it.each([
    ['no type', { title: 'x' }, 'type'],
    ['an empty type', { ...VALID, type: '' }, 'type'],
    ['a type of 65 characters', { ...VALID, type: 'a'.repeat(65) }, 'type'],
    ['an upper-case type', { ...VALID, type: 'Order' }, 'type'],
    ['a type with a space', { ...VALID, type: 'a b' }, 'type'],
    ['a type followed by a line break', { ...VALID, type: 'a\n' }, 'type'],
    ['a type that is not a string', { ...VALID, type: ['a'] }, 'type'],
    ['no title', { type: 'a' }, 'title'],
    ['an empty title', { ...VALID, title: '' }, 'title'],
    ['a title of 201 characters', { ...VALID, title: 't'.repeat(201) }, 'title'],
    ['a title that is not a string', { ...VALID, title: 5 }, 'title'],
    ['a title with a line break', { ...VALID, title: 'a\nb' }, 'title'],
    ['a title with a bidirectional override', { ...VALID, title: 'a\u202eb' }, 'title'],
    ['a body of 1001 characters', { ...VALID, body: 'b'.repeat(1001) }, 'body'],
    ['a null body', { ...VALID, body: null }, 'body'],
    ['a body with a tab', { ...VALID, body: 'a\tb' }, 'body'],
    ['a body with a line separator', { ...VALID, body: 'a\u2028b' }, 'body'],
    ['a null target', { ...VALID, target: null }, 'target'],
    ['a target that is not an object', { ...VALID, target: '/a' }, 'target'],
    ['a target of another kind', { ...VALID, target: { kind: 'url', path: '/a' } }, 'target'],
    ['a route with no path', { ...VALID, target: { kind: 'route' } }, 'target'],
    ['a relative path', { ...VALID, target: { kind: 'route', path: 'a' } }, 'target'],
    [
      'a path naming a host',
      { ...VALID, target: { kind: 'route', path: '//evil.test' } },
      'target'
    ],
    ['a URL', { ...VALID, target: { kind: 'route', path: 'https://evil.test' } }, 'target'],
    ['a backslash', { ...VALID, target: { kind: 'route', path: '/\\evil.test' } }, 'target'],
    ['a path with a tab', { ...VALID, target: { kind: 'route', path: '/\t/evil' } }, 'target'],
    [
      'a path of 513',
      { ...VALID, target: { kind: 'route', path: `/${'p'.repeat(512)}` } },
      'target'
    ]
  ])('refuses %s', (_title, input, field) => {
    expect(refusal(input)).toStrictEqual(invalid(field))
  })

  it('never puts the refused value in the error', () => {
    let message = ''
    try {
      contentOf({ ...VALID, title: 'secret-title\n' })
    } catch (error) {
      message = JSON.stringify((error as NotificationException).getResponse())
    }

    expect(message).toContain('title')
    expect(message).not.toContain('secret-title')
  })
})

describe('newView', () => {
  it('is an unread item with its own copy of the target', () => {
    const content = contentOf({ ...VALID, body: 'B', target: { kind: 'route', path: '/a' } })
    const view = newView('id', content, 7)

    expect({ ...view }).toStrictEqual({ id: 'id', ...content, createdAt: 7, readAt: null })
    expect(view.target).not.toBe(content.target)
    expect('body' in newView('id', contentOf(VALID), 7)).toBe(false)
    expect('target' in newView('id', contentOf(VALID), 7)).toBe(false)
  })
})

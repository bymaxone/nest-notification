/**
 * @fileoverview Holds the list cursor to its scope: one issued for a tenant, a filter set, a
 * window or a page size opens for that scope only, and a forged cursor opens for none.
 * @layer admin
 */

import type { NotificationException } from '@bymax-one/nest-notification'

import { issueCursor, openCursor } from './admin-cursor'
import type { CursorScope } from './admin-cursor'

const SCOPE: CursorScope = {
  tenantId: 'acme',
  source: 'tenants',
  query: {
    channel: 'email',
    result: 'sent',
    template: 'welcome',
    from: 1000,
    to: 2000,
    limit: 5
  }
}

/** The code an attempt is refused with. */
function refusedWith(attempt: () => unknown): { code: string; details: unknown } {
  try {
    attempt()
  } catch (error) {
    const raised = error as NotificationException
    return {
      code: raised.code,
      details: (raised.getResponse() as { error: { details: unknown } }).error.details
    }
  }
  throw new Error('no refusal was raised')
}

describe('list cursor', () => {
  it('should open for the scope that issued it and answer the reader cursor', () => {
    expect(openCursor(SCOPE, issueCursor(SCOPE, '42'))).toBe('42')
  })

  it('should hand an edited position to the reader and keep it inside the same scope', () => {
    const issued = JSON.parse(Buffer.from(issueCursor(SCOPE, '42'), 'base64url').toString('utf8'))
    const edited = Buffer.from(JSON.stringify({ f: issued.f, c: '999' })).toString('base64url')

    expect(openCursor(SCOPE, edited)).toBe('999')
    expect(refusedWith(() => openCursor({ ...SCOPE, tenantId: 'other' }, edited))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'cursor' }
    })
  })

  it('should carry a 24-character hexadecimal digest of the scope, never the scope itself', () => {
    const issued = JSON.parse(
      Buffer.from(issueCursor(SCOPE, '42'), 'base64url').toString('utf8')
    ) as { f: string; c: string }

    expect(issued.c).toBe('42')
    expect(issued.f).toMatch(/^[0-9a-f]{24}$/)
  })

  it.each([
    ['not JSON', 'not json'],
    ['JSON null', 'null'],
    ['a number', '7'],
    ['a string', '"abc"'],
    ['an array', '[]'],
    ['an object with no fields', '{}'],
    ['a count that is not a string', '{"f":"x","c":1}']
  ])('should refuse a cursor that is %s with the cursor refusal', (_name, text) => {
    const forged = Buffer.from(text).toString('base64url')

    expect(refusedWith(() => openCursor(SCOPE, forged))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'cursor' }
    })
  })

  it('should refuse a cursor whose count is not a string even when its scope matches', () => {
    const issued = JSON.parse(
      Buffer.from(issueCursor(SCOPE, '42'), 'base64url').toString('utf8')
    ) as { f: string }
    const forged = Buffer.from(JSON.stringify({ f: issued.f, c: 42 })).toString('base64url')

    expect(refusedWith(() => openCursor(SCOPE, forged))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'cursor' }
    })
  })

  it('should bind a platform cursor to the platform', () => {
    const platform: CursorScope = { ...SCOPE, tenantId: null }

    expect(openCursor(platform, issueCursor(platform, '7'))).toBe('7')
    expect(refusedWith(() => openCursor(SCOPE, issueCursor(platform, '7')))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'cursor' }
    })
  })

  it.each([
    ['another tenant', { ...SCOPE, tenantId: 'other' }],
    ['another channel', { ...SCOPE, query: { ...SCOPE.query, channel: 'push' as const } }],
    ['no channel', { ...SCOPE, query: { ...SCOPE.query, channel: undefined } }],
    ['another result', { ...SCOPE, query: { ...SCOPE.query, result: 'failed' as const } }],
    ['no result', { ...SCOPE, query: { ...SCOPE.query, result: undefined } }],
    ['another template', { ...SCOPE, query: { ...SCOPE.query, template: 'other' } }],
    ['no template', { ...SCOPE, query: { ...SCOPE.query, template: undefined } }],
    ['another from', { ...SCOPE, query: { ...SCOPE.query, from: 1001 } }],
    ['another to', { ...SCOPE, query: { ...SCOPE.query, to: 2001 } }],
    ['another limit', { ...SCOPE, query: { ...SCOPE.query, limit: 6 } }]
  ])('should refuse a cursor replayed for %s', (_name, other) => {
    expect(refusedWith(() => openCursor(other, issueCursor(SCOPE, '42')))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'cursor' }
    })
  })

  it('should keep a shared tenant boundary: a and b:c is not ab and c', () => {
    const one: CursorScope = { ...SCOPE, tenantId: 'a,b' }
    const two: CursorScope = {
      ...SCOPE,
      tenantId: 'a',
      query: { ...SCOPE.query, channel: undefined }
    }

    expect(() => openCursor(two, issueCursor(one, '1'))).toThrow()
  })

  it.each([
    ['plain digits', '42'],
    ['not base64 json', Buffer.from('not json').toString('base64url')],
    ['json null', Buffer.from('null').toString('base64url')],
    ['json without fields', Buffer.from('{}').toString('base64url')],
    [
      'a numeric reader cursor',
      Buffer.from(JSON.stringify({ f: 'x', c: 1 })).toString('base64url')
    ],
    ['a wrong fingerprint', Buffer.from(JSON.stringify({ f: 'x', c: '1' })).toString('base64url')],
    ['a string fingerprint only', Buffer.from(JSON.stringify({ f: 'x' })).toString('base64url')]
  ])('should refuse a forged cursor: %s', (_name, forged) => {
    expect(refusedWith(() => openCursor(SCOPE, forged))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'cursor' }
    })
  })
})

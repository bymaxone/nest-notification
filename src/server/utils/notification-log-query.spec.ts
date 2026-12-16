/**
 * @fileoverview Specs for the log query check: what is accepted, and that every refusal names its
 * field and never carries the value it refused.
 * @layer test
 */

import type { NotificationLogQuery } from '../interfaces/notification-log-repository.interface'

import { NotificationException } from '../errors/notification-exception'

import { MAX_LOG_PAGE_SIZE, assertLogQuery } from './notification-log-query'

const valid: NotificationLogQuery = {
  tenantId: 't1',
  entryClass: 'delivery',
  from: 0,
  to: 10,
  limit: 10
}

/** A query with `change` laid over a valid one: what a caller without the types can send. */
const bad = (change: Record<string, unknown>): unknown => ({ ...valid, ...change })

/** The check, called as a caller without the types calls it: with any value. */
const check = (query: unknown): void => {
  Reflect.apply(assertLogQuery, undefined, [query])
}

/** The code and details a refusal carries. */
function refusal(query: unknown): { code: unknown; details: unknown; text: string } {
  try {
    check(query)
  } catch (error) {
    if (!(error instanceof NotificationException)) throw error
    const body = error.getResponse() as { error: { details: unknown } }
    return {
      code: error.code,
      details: body.error.details,
      text: JSON.stringify(body)
    }
  }
  throw new Error('the query was accepted')
}

describe('assertLogQuery', () => {
  it.each([
    ['a tenant query', valid],
    ['a platform query', bad({ tenantId: null })],
    ['an activity query', bad({ entryClass: 'activity' })],
    ['every filter', bad({ channels: ['email', 'in_app'], verbs: ['sent'], purpose: 'welcome' })],
    ['a push category as the purpose', bad({ purpose: 'order.shipped' })],
    ['an inbox item type as the purpose', bad({ purpose: 'billing_due-2.x' })],
    ['an OTP purpose as the purpose', bad({ purpose: 'Login:Step_2' })],
    ['a template name with a slash as the purpose', bad({ purpose: 'welcome/v2' })],
    ['a purpose with a space', bad({ purpose: 'order shipped' })],
    ['a cursor', bad({ cursor: '12' })],
    ['the largest page', bad({ limit: MAX_LOG_PAGE_SIZE })]
  ])('should accept %s', (_name, query) => {
    expect(() => check(query)).not.toThrow()
  })

  it.each([
    ['query', null],
    ['query', 'text'],
    ['entryClass', bad({ entryClass: 'both' })],
    ['channels', bad({ channels: [] })],
    ['channels', bad({ channels: ['fax'] })],
    ['channels', bad({ channels: 'email' })],
    ['channels', bad({ channels: ['email', 'fax'] })],
    ['channels', bad({ channels: [5] })],
    ['verbs', bad({ verbs: [] })],
    ['verbs', bad({ verbs: ['hacked'] })],
    ['verbs', bad({ verbs: ['sent', 'hacked'] })],
    ['purpose', bad({ purpose: '' })],
    ['purpose', bad({ purpose: 'a'.repeat(65) })],
    ['purpose', bad({ purpose: 'order\nshipped' })],
    ['purpose', bad({ purpose: 'order\u2028shipped' })],
    ['purpose', bad({ purpose: 5 })],
    ['from', bad({ from: 1.5 })],
    ['from', bad({ from: '0' })],
    ['to', bad({ to: Number.NaN })],
    ['to', bad({ from: 10, to: 10 })],
    ['to', bad({ from: 11, to: 10 })],
    ['limit', bad({ limit: 0 })],
    ['limit', bad({ limit: 1.5 })],
    ['limit', bad({ limit: '5' })],
    ['cursor', bad({ cursor: 5 })]
  ])('should refuse a malformed %s by naming it', (field, query) => {
    const { code, details } = refusal(query)

    expect(code).toBe('notification.invalid_query')
    expect(details).toEqual(field === 'query' ? { field: 'query' } : { field })
  })

  it('should refuse a limit above the bound with the bound', () => {
    const { code, details } = refusal(bad({ limit: MAX_LOG_PAGE_SIZE + 1 }))

    expect(code).toBe('notification.limit_exceeded')
    expect(details).toEqual({ field: 'limit', max: MAX_LOG_PAGE_SIZE })
  })

  it('should refuse a tenant id that cannot identify a tenant', () => {
    const { code, details } = refusal(bad({ tenantId: '' }))

    expect(code).toBe('notification.invalid_scope_identifier')
    expect(details).toMatchObject({ boundary: 'NotificationLogReader', parameter: 'tenantId' })
  })

  it('should never carry the refused value', () => {
    const { text } = refusal(bad({ verbs: ['planted-value'] }))

    expect(text).not.toContain('planted-value')
  })
})

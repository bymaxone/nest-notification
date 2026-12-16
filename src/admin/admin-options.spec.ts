/**
 * @fileoverview Holds the admin options to their defaults and to the refusal of a value that is
 * not a positive integer, without ever quoting the value.
 * @layer admin
 */

import { MAX_LOG_PAGE_SIZE } from '@bymax-one/nest-notification'

import { resolveAdminOptions } from './admin-options'

describe('resolveAdminOptions', () => {
  it('should answer every default when nothing is given', () => {
    expect(resolveAdminOptions()).toEqual({
      maxWindowMs: 604_800_000,
      defaultLimit: 50,
      maxLimit: 100,
      maxPreviewBytes: 262_144,
      timeoutMs: 5_000,
      verification: { successTtlMs: 300_000, failureTtlMs: 30_000, timeoutMs: 4_000 }
    })
  })

  it('should keep every value that is given', () => {
    expect(
      resolveAdminOptions({
        maxWindowMs: 1,
        defaultLimit: 2,
        maxLimit: 3,
        maxPreviewBytes: 4,
        timeoutMs: 5,
        health: { successTtlMs: 6, failureTtlMs: 7, timeoutMs: 8 }
      })
    ).toEqual({
      maxWindowMs: 1,
      defaultLimit: 2,
      maxLimit: 3,
      maxPreviewBytes: 4,
      timeoutMs: 5,
      verification: { successTtlMs: 6, failureTtlMs: 7, timeoutMs: 8 }
    })
  })

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, '5'])(
    'should refuse %p without quoting it',
    (value) => {
      const attempt = (): unknown => resolveAdminOptions({ timeoutMs: value as number })

      expect(attempt).toThrow('BymaxNotificationAdminModule: timeoutMs must be a positive integer')
    }
  )

  it.each([
    ['maxLimit', { maxLimit: 0 }],
    ['defaultLimit', { defaultLimit: 0 }],
    ['maxWindowMs', { maxWindowMs: 0 }],
    ['maxPreviewBytes', { maxPreviewBytes: 0 }],
    ['timeoutMs', { timeoutMs: 0 }],
    ['health.successTtlMs', { health: { successTtlMs: 0 } }],
    ['health.failureTtlMs', { health: { failureTtlMs: 0 } }],
    ['health.timeoutMs', { health: { timeoutMs: 0 } }]
  ])('should name %s exactly when it is not a positive integer', (option, patch) => {
    expect(() => resolveAdminOptions(patch)).toThrow(
      new Error(`BymaxNotificationAdminModule: ${option} must be a positive integer`)
    )
  })

  it('should refuse a health option that is not a positive integer', () => {
    expect(() => resolveAdminOptions({ health: { timeoutMs: 0 } })).toThrow(
      'health.timeoutMs must be a positive integer'
    )
  })

  it('should refuse a maxLimit above the reader page bound', () => {
    expect(() => resolveAdminOptions({ maxLimit: MAX_LOG_PAGE_SIZE + 1 })).toThrow(
      'maxLimit must not exceed the log reader page bound'
    )
    expect(resolveAdminOptions({ maxLimit: MAX_LOG_PAGE_SIZE }).maxLimit).toBe(MAX_LOG_PAGE_SIZE)
  })

  it('should refuse a defaultLimit above maxLimit', () => {
    expect(() => resolveAdminOptions({ defaultLimit: 11, maxLimit: 10 })).toThrow(
      'defaultLimit must not exceed maxLimit'
    )
    expect(resolveAdminOptions({ defaultLimit: 10, maxLimit: 10 }).defaultLimit).toBe(10)
  })
})

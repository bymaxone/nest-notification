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
      verification: { successTtlMs: 300_000, failureTtlMs: 30_000, timeoutMs: 4_000 },
      testSend: null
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
      verification: { successTtlMs: 6, failureTtlMs: 7, timeoutMs: 8 },
      testSend: null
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

  describe('timer ceiling', () => {
    const CEILING = 2_147_483_647

    it.each([
      ['timeoutMs', (value: number) => ({ timeoutMs: value })],
      ['health.timeoutMs', (value: number) => ({ health: { timeoutMs: value } })]
    ])('should accept %s at the ceiling a timer holds', (option, build) => {
      const resolved = resolveAdminOptions(build(CEILING))

      expect(option === 'timeoutMs' ? resolved.timeoutMs : resolved.verification.timeoutMs).toBe(
        CEILING
      )
    })

    it.each([
      ['timeoutMs', (value: number) => ({ timeoutMs: value })],
      ['health.timeoutMs', (value: number) => ({ health: { timeoutMs: value } })]
    ])('should refuse %s one above the ceiling, naming it and never its value', (option, build) => {
      const attempt = (): unknown => resolveAdminOptions(build(CEILING + 1))

      expect(attempt).toThrow(
        new Error(
          `BymaxNotificationAdminModule: ${option} must be a positive integer of at most ${String(CEILING)}`
        )
      )
    })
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

  describe('testSend', () => {
    const store = {
      tryAcquire: jest.fn(),
      release: jest.fn()
    }

    it('should default the cooldown to 60 seconds and keep the store', () => {
      expect(resolveAdminOptions({ testSend: { store } }).testSend).toStrictEqual({
        store,
        cooldownSeconds: 60
      })
    })

    it('should keep a cooldown that is given, up to an hour', () => {
      expect(
        resolveAdminOptions({ testSend: { store, cooldownSeconds: 3_600 } }).testSend
          ?.cooldownSeconds
      ).toBe(3_600)
      expect(
        resolveAdminOptions({ testSend: { store, cooldownSeconds: 1 } }).testSend?.cooldownSeconds
      ).toBe(1)
    })

    it.each([0, -1, 1.5, Number.NaN, '60', 3_601])(
      'should refuse the cooldown %p without quoting it',
      (value) => {
        const attempt = (): unknown =>
          resolveAdminOptions({ testSend: { store, cooldownSeconds: value as number } })

        expect(attempt).toThrow(
          /^BymaxNotificationAdminModule: testSend\.cooldownSeconds must (be|not)/
        )
        expect(() => attempt()).toThrow(expect.not.stringContaining(String(value)))
      }
    )

    it.each([
      ['missing', {}],
      ['null', { store: null }],
      ['without release', { store: { tryAcquire: jest.fn() } }],
      ['without tryAcquire', { store: { release: jest.fn() } }],
      ['string members', { store: { tryAcquire: 'x', release: 'y' } }]
    ])('should refuse a store that is %s', (_name, testSend) => {
      expect(() => resolveAdminOptions({ testSend } as never)).toThrow(
        'BymaxNotificationAdminModule: testSend.store must implement tryAcquire and release'
      )
    })

    it.each([null, 'on', 3, []])('should refuse the option %p that is not an object', (value) => {
      expect(() => resolveAdminOptions({ testSend: value } as never)).toThrow(
        'BymaxNotificationAdminModule: testSend must be an object'
      )
    })
  })
})

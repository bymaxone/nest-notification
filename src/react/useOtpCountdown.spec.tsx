/**
 * @fileoverview Pins `useOtpCountdown`: the remainder and its MM:SS or HH:MM:SS format, one tick per
 * interval, a single `onExpired` call at zero and interval cleanup. It also covers a null,
 * non-finite or already expired `expiresAt`.
 * @layer api
 * @jest-environment @stryker-mutator/jest-runner/jest-env/jsdom
 */
import { act, renderHook } from '@testing-library/react'

import { useOtpCountdown } from './useOtpCountdown'

describe('useOtpCountdown', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.setSystemTime(0)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  // A null expiry disables the countdown entirely.
  it('should report zero/expired/00:00 when expiresAt is null', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: null }))

    expect(result.current.remainingSeconds).toBe(0)
    expect(result.current.expired).toBe(true)
    expect(result.current.formatted).toBe('00:00')
  })

  // A null expiry takes the dedicated early-return branch (set 0, stop) and must
  // NOT fire onExpired — pins `if (expiresAt === null)`: a mutant skipping that
  // branch would fall through to the `initial === 0` path and spuriously fire it.
  it('should not call onExpired when expiresAt is null', () => {
    const onExpired = jest.fn()

    const { result } = renderHook(() => useOtpCountdown({ expiresAt: null, onExpired }))

    expect(result.current.remainingSeconds).toBe(0)
    expect(onExpired).not.toHaveBeenCalled()
  })

  // An expiry that is not a finite number is no countdown: the same state as null,
  // with no timer started and no expiry reported.
  it.each([NaN, Infinity, -Infinity])('should treat an expiresAt of %p like null', (expiresAt) => {
    const onExpired = jest.fn()

    const { result } = renderHook(() => useOtpCountdown({ expiresAt, onExpired }))

    expect(result.current.remainingSeconds).toBe(0)
    expect(result.current.expired).toBe(true)
    expect(result.current.formatted).toBe('00:00')
    expect(jest.getTimerCount()).toBe(0)
    expect(onExpired).not.toHaveBeenCalled()
  })

  // A running countdown whose expiry turns invalid drops to zero and stops its timer.
  it('should stop a running countdown when expiresAt turns non-finite', () => {
    const { result, rerender } = renderHook(
      ({ expiresAt }: { expiresAt: number }) => useOtpCountdown({ expiresAt }),
      { initialProps: { expiresAt: 60_000 } }
    )

    rerender({ expiresAt: NaN })

    expect(result.current.formatted).toBe('00:00')
    expect(jest.getTimerCount()).toBe(0)
  })

  // The initial remainder is derived from `expiresAt` and formatted MM:SS.
  it('should compute the initial remainder and format MM:SS', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 90_000 }))

    expect(result.current.remainingSeconds).toBe(90)
    expect(result.current.expired).toBe(false)
    expect(result.current.formatted).toBe('01:30')
  })

  // Each tick recomputes the remainder from the (faked) wall clock.
  it('should decrement on each tick', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 60_000 }))

    act(() => {
      jest.advanceTimersByTime(1000)
    })
    expect(result.current.remainingSeconds).toBe(59)

    act(() => {
      jest.advanceTimersByTime(2000)
    })
    expect(result.current.remainingSeconds).toBe(57)
  })

  // onExpired fires exactly once at zero and the interval stops afterwards.
  it('should call onExpired once at zero and stop ticking', () => {
    const onExpired = jest.fn()
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 3000, onExpired }))

    act(() => {
      jest.advanceTimersByTime(3000)
    })
    expect(result.current.remainingSeconds).toBe(0)
    expect(result.current.expired).toBe(true)
    expect(onExpired).toHaveBeenCalledTimes(1)

    act(() => {
      jest.advanceTimersByTime(5000)
    })
    expect(onExpired).toHaveBeenCalledTimes(1)
  })

  // Reaching zero without a callback must not throw.
  it('should reach zero without throwing when no onExpired is given', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 1000 }))

    act(() => {
      jest.advanceTimersByTime(1000)
    })

    expect(result.current.remainingSeconds).toBe(0)
  })

  // An hour or more switches the format to HH:MM:SS.
  it('should format HH:MM:SS once an hour or more remains', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 3_661_000 }))

    expect(result.current.formatted).toBe('01:01:01')
  })

  // A custom tick cadence fires sooner than the 1s default.
  it('should honor a custom tick interval', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 60_000, tickIntervalMs: 500 }))

    act(() => {
      jest.advanceTimersByTime(500)
    })

    expect(result.current.remainingSeconds).toBe(59)
  })

  // Unmounting tears the interval down.
  it('should clear the interval on unmount', () => {
    const clearSpy = jest.spyOn(globalThis, 'clearInterval')
    const { unmount } = renderHook(() => useOtpCountdown({ expiresAt: 60_000 }))

    unmount()

    expect(clearSpy).toHaveBeenCalled()
  })

  // Swapping `expiresAt` recomputes the remainder without waiting for a tick.
  it('should reset immediately when expiresAt changes', () => {
    const { result, rerender } = renderHook(
      (props: { expiresAt: number }) => useOtpCountdown(props),
      { initialProps: { expiresAt: 30_000 } }
    )
    expect(result.current.remainingSeconds).toBe(30)

    rerender({ expiresAt: 120_000 })

    expect(result.current.remainingSeconds).toBe(120)
  })

  // An already-past expiry fires onExpired on mount and never starts a clock.
  it('should fire onExpired immediately and start no interval when already expired', () => {
    const onExpired = jest.fn()
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval')

    const { result } = renderHook(() => useOtpCountdown({ expiresAt: -1000, onExpired }))

    expect(result.current.remainingSeconds).toBe(0)
    expect(result.current.expired).toBe(true)
    expect(onExpired).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy).not.toHaveBeenCalled()

    act(() => {
      jest.advanceTimersByTime(10_000)
    })
    expect(onExpired).toHaveBeenCalledTimes(1)
  })

  // The immediate-expiry path is safe when no onExpired callback is supplied.
  it('should reach zero immediately without throwing when already expired and no callback', () => {
    const { result } = renderHook(() => useOtpCountdown({ expiresAt: 0 }))

    expect(result.current.remainingSeconds).toBe(0)
    expect(result.current.expired).toBe(true)
  })

  describe('tickIntervalMs a timer cannot hold', () => {
    const CEILING = 2_147_483_647

    function intervalDelays(tickIntervalMs: number): unknown[] {
      const spy = jest.spyOn(globalThis, 'setInterval')
      renderHook(() => useOtpCountdown({ expiresAt: 60_000, tickIntervalMs }))
      const delays = spy.mock.calls.map((call) => call[1])
      spy.mockRestore()
      return delays
    }

    it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5, 0, 0.5])(
      'should tick every second when tickIntervalMs is %p',
      (value) => {
        expect(intervalDelays(value)).toEqual([1000])
      }
    )

    it('should hold a tickIntervalMs above the ceiling to the ceiling', () => {
      expect(intervalDelays(CEILING + 1)).toEqual([CEILING])
    })

    it.each([1, 500, CEILING])('should keep a tickIntervalMs of %p', (value) => {
      expect(intervalDelays(value)).toEqual([value])
    })

    it.each([
      [1.5, 1],
      [250.9, 250]
    ])('should truncate a fractional tickIntervalMs of %p to %p', (value, whole) => {
      expect(intervalDelays(value)).toEqual([whole])
    })
  })
})

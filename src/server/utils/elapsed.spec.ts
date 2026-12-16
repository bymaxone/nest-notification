/**
 * @fileoverview Specs for the stopwatch.
 * @layer test
 */

import { performance } from 'node:perf_hooks'

import { startTimer } from './elapsed'

describe('startTimer', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('answers whole milliseconds, rounded down, from the monotonic clock', () => {
    const clock = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(5)
      .mockReturnValueOnce(7.999)
      .mockReturnValueOnce(8)
    const elapsed = startTimer()
    expect(elapsed()).toBe(2)
    expect(elapsed()).toBe(3)
    expect(clock).toHaveBeenCalledTimes(3)
  })

  it('answers 0 before a whole millisecond has passed', () => {
    jest.spyOn(performance, 'now').mockReturnValueOnce(10).mockReturnValueOnce(10.5)
    expect(startTimer()()).toBe(0)
  })

  it('does not read process.hrtime', () => {
    const hrtime = jest.spyOn(process.hrtime, 'bigint')
    startTimer()()
    expect(hrtime).not.toHaveBeenCalled()
  })
})

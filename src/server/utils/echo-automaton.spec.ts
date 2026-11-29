/**
 * @fileoverview The bounds of the echo matcher. Each one leaves the excerpts unchanged when it is
 * off by one, so it is asserted on what the matcher builds. Every call of the matcher runs under a
 * time bound, so a loop that no longer ends fails an assertion instead of hanging the suite.
 * @layer domain
 */

import { runInNewContext } from 'node:vm'

import { buildEchoAutomaton, echoUnits, lastPosition, longestEchoFrom } from './echo-automaton'

/**
 * Calls `work` under the `timeout` of `node:vm`, which stops a synchronous loop and throws. The
 * inputs here are a few units long, so the bound is only ever reached by a loop that does not end.
 *
 * @see https://nodejs.org/api/vm.html#vmruninnewcontextcode-contextobject-options
 */
function bounded<T>(work: () => T): T {
  const done: T[] = []
  expect(() =>
    runInNewContext('done.push(work())', { done, work }, { timeout: 2_000 })
  ).not.toThrow()
  return done[0] as T
}

describe('echoUnits', () => {
  // -1 is no UTF-16 code unit, so no run of a reference can cross from one field into the next.
  it('should end each field with a value no character has', () => {
    expect(echoUnits(['ab', 'c'])).toStrictEqual([97, 98, -1, 99, -1])
  })

  // Code units, not code points: the offsets are used to slice the field.
  it('should give one unit per UTF-16 code unit', () => {
    expect(echoUnits(['😀'])).toStrictEqual([0xd83d, 0xde00, -1])
  })
})

describe('buildEchoAutomaton', () => {
  // A run of one character only ever extends a solid transition, which is linked to and not cloned.
  it('should hold one state per unit of a run of one character', () => {
    const { states, created } = bounded(() => buildEchoAutomaton([97, 97, 97, 97]))

    expect(states).toHaveLength(4)
    expect(created).toStrictEqual(states)
  })

  // "abb": the second `b` splits the state that stood for both `b` and `ab`.
  it('should clone the state a transition only reaches through a longer string', () => {
    const { states, created } = bounded(() => buildEchoAutomaton([98, 98, 97]))

    expect(created).toHaveLength(3)
    expect(states).toHaveLength(4)
  })
})

describe('lastPosition', () => {
  it('should be the index of the last code unit', () => {
    expect(lastPosition('abc')).toBe(2)
  })
})

describe('longestEchoFrom', () => {
  it('should measure, at every unit, the longest run the reference contains', () => {
    const lengths = bounded(() => longestEchoFrom(echoUnits(['xabc', 'bz']), 'abcz'))

    expect([...lengths]).toStrictEqual([0, 3, 2, 1, 0, 1, 1, 0])
  })

  // A clone takes over only the transitions that led to the state it was cloned from. Taking over
  // an ancestor's other transitions too reports a run of six, which this reference does not hold.
  it('should not report a run longer than the reference contains', () => {
    const lengths = bounded(() => longestEchoFrom(echoUnits(['aabaaa']), 'aaabaa'))

    expect([...lengths]).toStrictEqual([5, 4, 3, 3, 2, 1, 0])
  })
})

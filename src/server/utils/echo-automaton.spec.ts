/**
 * @fileoverview The bounds of the echo matcher. Each one leaves the excerpts unchanged when it is
 * off by one, so it is asserted on what the matcher builds.
 * @layer domain
 */

import { buildEchoAutomaton, echoUnits, lastPosition, longestEchoFrom } from './echo-automaton'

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
    const { states, created } = buildEchoAutomaton([97, 97, 97, 97])

    expect(states).toHaveLength(4)
    expect(created).toStrictEqual(states)
  })

  // "abb": the second `b` splits the state that stood for both `b` and `ab`.
  it('should clone the state a transition only reaches through a longer string', () => {
    const { states, created } = buildEchoAutomaton([98, 98, 97])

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
    expect([...longestEchoFrom(echoUnits(['xabc', 'bz']), 'abcz')]).toStrictEqual([
      0, 3, 2, 1, 0, 1, 1, 0
    ])
  })
})

/**
 * @fileoverview The prototypes of the array and string iterators are taken without reading
 * a global constructor: a host that replaced `Array` or `String` before the realm-root
 * check loads cannot choose which prototype the baseline holds.
 * @layer utils
 */

describe('realm-root when the global Array and String were replaced before it loads', () => {
  it('should hold the real iterator prototypes, not the ones a replacement hands out', () => {
    const planted = { next: () => ({ done: true, value: undefined }) }
    const fakeIterator = (): object => Object.create(planted)
    const handed = (): object => ({ [Symbol.iterator]: fakeIterator })
    // Everything but a call or a construction is the real constructor's, so its statics and its
    // prototype are still found.
    const fake = (target: object): object => new Proxy(target, { apply: handed, construct: handed })
    const real = {
      Array: globalThis.Array,
      String: globalThis.String
    }
    let loaded: typeof import('./realm-root') | undefined
    try {
      jest.isolateModules(() => {
        // What the check imports loads first, with the real constructors: only the check itself is
        // loaded under the replacements.
        require('./bounded-list')
        require('./captured-crypto')
        require('./realm-instance-of')
        Object.assign(globalThis, {
          Array: fake(real.Array),
          String: fake(real.String)
        })
        loaded = require('./realm-root')
      })
    } finally {
      Object.assign(globalThis, real)
    }

    const holders = loaded?.BASELINE_MEMBERS.map(([holder]) => holder) ?? []

    expect(holders.length).toBeGreaterThan(0)
    expect(holders.some((holder) => holder === planted)).toBe(false)
  })
})

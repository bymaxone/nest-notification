/**
 * @fileoverview The `Symbol.hasInstance` the library's `instanceof` tests read: none of the
 * constructors it tests against owns one, and each inherits the fixed one of `Function.prototype`
 * through the chain it had at load. A planted one, or a link swapped for a prototype that answers,
 * decides the test instead, and the realm-root check counts it.
 * @layer infrastructure
 */

// Captured when the module loads, so a host that replaces a built-in later cannot change the answer.
const descriptorOf = Object.getOwnPropertyDescriptor
const hasOwn = Object.hasOwn
const same = Object.is
const uncurry = Function.prototype.bind.bind(Function.prototype.call) as <A extends unknown[], R>(
  fn: (...args: A) => R
) => (self: unknown, ...args: A) => R
const nth = uncurry(Array.prototype.at) as <T>(list: ArrayLike<T>, index: number) => T | undefined
const prototypeOf = Object.getPrototypeOf
const HAS_INSTANCE = Symbol.hasInstance

/**
 * Whether a link is the `Function.prototype` of its realm: the one object that owns a
 * `Symbol.hasInstance` that can be neither replaced nor removed.
 *
 * @param link - A link of a constructor's prototype chain.
 * @returns `true` for that `Function.prototype`.
 */
function endsChain(link: object): boolean {
  return descriptorOf(link, HAS_INSTANCE)?.configurable === false
}

/**
 * A constructor's prototype chain at load, up to the `Function.prototype` of its realm. A typed array
 * or a buffer can come from another realm than the library's (a test runner's sandbox), so the chain
 * ends at the link that owns the fixed `Symbol.hasInstance`, not at this realm's `Function.prototype`.
 *
 * @param constructor - A constructor the library tests with `instanceof`.
 * @returns The constructor, the prototypes it inherits from, and that `Function.prototype`.
 */
function linksOf(constructor: object): object[] {
  const links: object[] = [constructor]
  for (let link = constructor; !endsChain(link) && prototypeOf(link) !== null;) {
    link = prototypeOf(link) as object
    links.push(link)
  }
  return links
}

/**
 * The constructors the library tests with `instanceof`, as the chains they had at load. An
 * `instanceof` reads `Symbol.hasInstance`, which none of them owns: it is inherited from
 * `Function.prototype`, where it can be neither replaced nor removed. One planted on a link, or a
 * link whose prototype was swapped for one that answers, decides the test instead.
 */
const INSTANCE_OF_CHAINS: ReadonlyArray<readonly object[]> = [Error, ArrayBuffer, Uint8Array].map(
  linksOf
)

/**
 * How many links of {@link INSTANCE_OF_CHAINS} before the last own a `Symbol.hasInstance` or no longer
 * inherit from the link they inherited from at load. Only links captured at load are asked, so a
 * prototype put in their place is compared and never asked anything.
 *
 * @returns The count.
 */
export function forgedInstanceChecks(): number {
  let forged = 0
  for (let chain = 0; nth(INSTANCE_OF_CHAINS, chain) !== undefined; chain += 1) {
    const links = nth(INSTANCE_OF_CHAINS, chain) as readonly object[]
    for (let at = 0; nth(links, at + 1) !== undefined; at += 1) {
      const link = nth(links, at) as object
      if (hasOwn(link, HAS_INSTANCE) || !same(prototypeOf(link), nth(links, at + 1))) {
        forged += 1
      }
    }
  }
  return forged
}

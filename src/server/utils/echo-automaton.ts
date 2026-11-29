/**
 * @fileoverview Finds, for every position of the error text, the longest run starting there that a
 * reference contains, in time linear in both: the matcher behind echo detection.
 * @layer domain
 */

/** One state of the suffix automaton `longestEchoFrom` builds over the error text. */
interface EchoState {
  length: number
  link: EchoState | null
  next: Map<number, EchoState>
  /** The longest match of the reference that ended at this state or below it. */
  best: number
}

/**
 * The UTF-16 code units of `fields`, each followed by -1. No character is -1, so no run found in a
 * reference crosses from one field into the next.
 */
export function echoUnits(fields: readonly string[]): number[] {
  return fields.flatMap((field) => [...field.split('').map((c) => c.charCodeAt(0)), -1])
}

/**
 * For every position of `units`, the length of the longest run starting there that occurs
 * somewhere in `reference`. `units` holds character codes, with -1 between fields: no character of
 * `reference` is -1, so no run crosses a separator.
 *
 * Computed in time linear in both strings, whatever they contain. Extending every occurrence of a
 * window character by character costs occurrences x extension, which on a repeated run is
 * quadratic: a relay quoting a large body of one repeated character held the event loop for
 * seconds. Here the shorter string, the error text, is indexed as a suffix automaton of its own
 * reverse and the reference is walked through it once.
 *
 * @param units - The character codes of the error fields, a -1 after each.
 * @param reference - The content the error may be echoing.
 * @returns One length per position of `units`.
 */
export function longestEchoFrom(units: readonly number[], reference: string): Int32Array {
  const { root, states, created } = buildEchoAutomaton(units)
  walkReference(root, reference)
  propagateMatches(states)
  // `created` follows the reversed text, so its last entry is the suffix of `units` starting at 0.
  return Int32Array.from(created.map((entry) => entry.best).reverse())
}

/**
 * A suffix automaton of reverse(`units`): a run of `units` starting at position p is a run of the
 * reversed sequence ending at size - 1 - p, so "the longest run at p that the reference contains"
 * is "the longest match ending at the state that prefix of the reversed sequence creates".
 *
 * @returns The root, every other state, and the state each prefix of the reversed sequence made.
 */
export function buildEchoAutomaton(units: readonly number[]): {
  root: EchoState
  states: EchoState[]
  created: EchoState[]
} {
  const root: EchoState = { length: 0, link: null, next: new Map(), best: 0 }
  const states: EchoState[] = []
  const created: EchoState[] = []
  let last = root
  for (const code of [...units].reverse()) {
    const current: EchoState = { length: last.length + 1, link: root, next: new Map(), best: 0 }
    states.push(current)
    created.push(current)
    extendAutomaton(states, last, current, code)
    last = current
  }
  return { root, states, created }
}

/** Adds `current`, the state of one more character, to the automaton: the standard extension. */
function extendAutomaton(
  states: EchoState[],
  last: EchoState,
  current: EchoState,
  code: number
): void {
  let walker: EchoState | null = last
  while (walker !== null && !walker.next.has(code)) {
    walker.next.set(code, current)
    walker = walker.link
  }
  const target = walker?.next.get(code)
  if (walker === null || target === undefined) {
    return
  }
  // A solid transition is linked to as it is: only a longer one needs a clone.
  if (walker.length + 1 === target.length) {
    current.link = target
    return
  }
  const clone: EchoState = {
    length: walker.length + 1,
    link: target.link,
    next: new Map(target.next),
    best: 0
  }
  states.push(clone)
  while (walker !== null && walker.next.get(code) === target) {
    walker.next.set(code, clone)
    walker = walker.link
  }
  target.link = clone
  current.link = clone
}

/** The index of the last code unit of `text`, where a walk of its reverse starts. */
export function lastPosition(text: string): number {
  return text.length - 1
}

/**
 * Walks reverse(`reference`) through the automaton; at each step `matched` is the longest suffix of
 * what has been read that is a run of the reversed sequence, and its state records it in `best`.
 */
function walkReference(root: EchoState, reference: string): void {
  let state = root
  let matched = 0
  for (let position = lastPosition(reference); position >= 0; position -= 1) {
    const code = reference.charCodeAt(position)
    while (state !== root && !state.next.has(code)) {
      // Only the root has no link, and the loop does not run for it.
      state = state.link as EchoState
      matched = state.length
    }
    const advanced = state.next.get(code)
    if (advanced !== undefined) {
      state = advanced
      matched += 1
      state.best = Math.max(state.best, matched)
    }
  }
}

/**
 * A match at a state is also a match at every state above it in the suffix-link tree, capped by
 * that state's own length (a suffix of the matched string is matched too); children are visited
 * before their parents, by decreasing length. A match at an ancestor then reaches every state
 * below it, because the matched string is a suffix of theirs: parents are visited before children.
 */
function propagateMatches(states: readonly EchoState[]): void {
  const byLength = [...states].sort((left, right) => right.length - left.length)
  // Every listed state has a link: only the root has none, and it is not listed.
  for (const child of byLength) {
    const parent = child.link as EchoState
    parent.best = Math.max(parent.best, Math.min(child.best, parent.length))
  }
  for (const child of [...byLength].reverse()) {
    child.best = Math.max(child.best, (child.link as EchoState).best)
  }
}

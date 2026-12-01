/**
 * @fileoverview Scenarios that break the rules of a scenario batch on purpose, run by
 * `scenariosForSuite` of `real-process.fixture` so its spec can show the batch reports each breach:
 * a held built-in left changed, a rejection left unhandled, a child that exits before its report.
 * @layer test
 */

import { types } from 'node:util'

/**
 * Changes one field of an own property's descriptor and keeps the value, so the child still works.
 *
 * @param target - The object that owns the property.
 * @param key - The property.
 */
function flipEnumerable(target: object, key: string): void {
  const descriptor = Reflect.getOwnPropertyDescriptor(target, key)
  if (descriptor === undefined) {
    throw new Error(`${key} is not an own property`)
  }
  Reflect.defineProperty(target, key, { ...descriptor, enumerable: descriptor.enumerable !== true })
}

/**
 * Leaves the realm as it found it.
 *
 * @param label - What the scenario resolves with, so a batch can hold more than one.
 * @returns The label.
 */
export async function clean(label: string): Promise<string> {
  return Promise.resolve(label)
}

/**
 * Leaves `Map.prototype.set` with another descriptor.
 *
 * @returns A note that it ran.
 */
export async function changeHeldPrototype(): Promise<string> {
  flipEnumerable(Map.prototype, 'set')
  return Promise.resolve('changed Map.prototype.set')
}

/**
 * Leaves the global `setTimeout` with another descriptor.
 *
 * @returns A note that it ran.
 */
export async function changeHeldGlobal(): Promise<string> {
  flipEnumerable(globalThis, 'setTimeout')
  return Promise.resolve('changed setTimeout')
}

/**
 * Leaves `isPromise` of node:util's `types` with another descriptor, the object a scenario replaces it on.
 *
 * @returns A note that it ran.
 */
export async function changeUtilTypes(): Promise<string> {
  flipEnumerable(types, 'isPromise')
  return Promise.resolve('changed types.isPromise')
}

/**
 * Leaves a rejected promise nobody handles.
 *
 * @returns A note that it ran.
 */
export async function leaveRejection(): Promise<string> {
  void Promise.reject(new Error('left unhandled'))
  return Promise.resolve('left a rejection')
}

/**
 * Ends the child before the scenario can report.
 *
 * @returns Never: the process exits.
 */
export async function exitChild(): Promise<string> {
  process.exit(3)
}

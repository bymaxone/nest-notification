/**
 * @fileoverview Builds the data a template is rendered with from the variables an admin gives.
 * @layer admin
 */

import { nullProto } from '../server/utils/read-options'

/** Defines an own, enumerable value; a name such as `__proto__` is data here, not a setter. */
function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(
    target,
    name,
    nullProto({ value, enumerable: true, writable: true, configurable: true })
  )
}

/** Sets `name` on `data` flat, and as a nested path when it has dots, without replacing a value. */
function setVariable(data: object, name: string, value: string): void {
  define(data, name, value)
  const path = name.split('.')
  let cursor: object = data
  for (const part of path.slice(0, -1)) {
    const next: unknown = Reflect.get(cursor, part)
    if (next === undefined) {
      const created = nullProto({})
      define(cursor, part, created)
      cursor = created
    } else if (typeof next === 'object' && next !== null) {
      cursor = next
    } else {
      return
    }
  }
  define(cursor, name.slice(name.lastIndexOf('.') + 1), value)
}

/**
 * The data a renderer receives for the variables of a preview or a test send: each name flat, and
 * a name with dots also as a nested path, so a renderer with nested paths enabled reads both. No
 * prototype, so a variable named like an inherited key plants nothing; a flat value is never
 * replaced by a nested path that runs through it.
 *
 * @param variables - The variables, by name.
 * @returns The data to render with.
 */
export function renderData(variables: ReadonlyMap<string, string>): Record<string, unknown> {
  const data = nullProto<Record<string, unknown>>({})
  for (const [name, value] of variables) {
    setVariable(data, name, value)
  }
  return data
}

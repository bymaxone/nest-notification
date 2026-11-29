/**
 * @fileoverview The root check never runs an accessor planted under the name of a descriptor field.
 * The `get` and `set` rows run in a child process (`realm-root.vm-context.spec.ts`): in a `vm`
 * context, the test worker's included, a descriptor of a global the sandbox provides that inherits
 * `get` or `set` is invalid and V8 aborts the process, so a check that read one would end the worker.
 * @layer infrastructure
 */

import { assertStandardRealmRoot } from './realm-root'

describe('descriptors read while the root holds an accessor named like a descriptor field', () => {
  it.each(['value', 'writable', 'enumerable', 'configurable'])(
    'should not run a planted %s while it compares the standard keys',
    (name) => {
      const ran = jest.fn(() => {
        throw new Error('planted accessor ran')
      })
      Object.defineProperty(Object.prototype, name, { get: ran, configurable: true })
      let caught: unknown
      try {
        assertStandardRealmRoot('Owner')
      } catch (error) {
        caught = error
      } finally {
        Reflect.deleteProperty(Object.prototype, name)
      }

      expect(ran).not.toHaveBeenCalled()
      expect(caught).toMatchObject({ code: 'notification.invalid_scope_identifier' })
    }
  )
})

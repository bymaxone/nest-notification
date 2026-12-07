/**
 * @fileoverview The shape of the option values the module hands to Nest's container.
 * @layer infrastructure
 */
import type { DynamicModule, FactoryProvider } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BYMAX_NOTIFICATION_OPTIONS } from './bymax-notification.constants'
import { BymaxNotificationModule } from './bymax-notification.module'
import { NoOpEmailProvider } from './providers/no-op-email.provider'
import { asProviderValue, nullProto } from './utils/read-options'

const options = () => ({
  email: { provider: new NoOpEmailProvider(), defaultFrom: 'noreply@acme.com' }
})

const async = (): DynamicModule => BymaxNotificationModule.forRootAsync({ useFactory: options })

// The raw options token is private to the module: the first provider of the async form holds it.
const raw = (module: DynamicModule): symbol =>
  (module.providers?.[0] as FactoryProvider).provide as symbol

const registrations = [
  ['forRoot', () => BymaxNotificationModule.forRoot(options()), () => BYMAX_NOTIFICATION_OPTIONS],
  ['forRootAsync', async, () => BYMAX_NOTIFICATION_OPTIONS],
  ['forRootAsync, raw', async, raw]
] as const

describe.each(registrations)('the option value of %s', (_name, register, tokenOf) => {
  it('has no prototype and an own constructor that no copy carries', async () => {
    const registered = register()
    const module = await Test.createTestingModule({ imports: [registered] }).compile()
    const value = module.get<object>(tokenOf(registered), { strict: false })

    expect(Object.getPrototypeOf(value)).toBeNull()
    expect(Object.getOwnPropertyDescriptor(value, 'constructor')).toEqual({
      value: Object,
      writable: false,
      enumerable: false,
      configurable: false
    })
    expect(Object.keys({ ...value })).not.toContain('constructor')
    await module.close()
  })
})

const FIXED = { value: Object, writable: false, enumerable: false, configurable: false }

describe('a constructor that is already there', () => {
  it('is replaced by one no copy carries', () => {
    const value = asProviderValue(nullProto({ a: 1, constructor: 'host' }))

    expect(Object.getOwnPropertyDescriptor(value, 'constructor')).toEqual(FIXED)
  })

  it.each(registrations)('from the host options does not reach %s', async (_name, _r, tokenOf) => {
    const hostile = () => ({ ...options(), constructor: 'host' })
    const registered =
      _name === 'forRoot'
        ? BymaxNotificationModule.forRoot(hostile())
        : BymaxNotificationModule.forRootAsync({ useFactory: hostile })
    const module = await Test.createTestingModule({ imports: [registered] }).compile()
    const value = module.get<object>(tokenOf(registered), { strict: false })

    expect(Object.getOwnPropertyDescriptor(value, 'constructor')).toEqual(FIXED)
    await module.close()
  })
})

// A descriptor with a prototype would find a `get` planted on the realm root next to its `value`,
// and `defineProperty` refuses the two together.
describe('the own constructor and a polluted realm root', () => {
  const plant = (): void => {
    Object.defineProperty(Object.prototype, 'get', { configurable: true, value: () => undefined })
  }

  it('is defined while Object.prototype.get is planted', () => {
    const target = nullProto({ a: 1 })
    let value: object
    plant()
    try {
      value = asProviderValue(target)
    } finally {
      Reflect.deleteProperty(Object.prototype, 'get')
    }

    expect(Object.keys(value)).toEqual(['a'])
  })
})

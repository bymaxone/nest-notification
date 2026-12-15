/**
 * @fileoverview The `push.devices` option: validation, defaults and the `deviceId`.
 * @layer test
 */

import { createHmac } from 'node:crypto'

import type { PushDevicesOptions } from '../interfaces/push-device.interface'

import { InMemoryPushDeviceStore } from './in-memory-push-device.store'
import {
  PUSH_DEVICES_KEYS,
  readPushDevicesOptions,
  resolvePushDevices,
  validatePushDevicesOptions
} from './push-device-options'

const SECRET = 's'.repeat(32)
const options = (change: Record<string, unknown> = {}): PushDevicesOptions => ({
  store: InMemoryPushDeviceStore,
  maxDevicesPerUser: 10,
  idSecret: SECRET,
  ...change
})

describe('push.devices option', () => {
  // A key that is not listed is never read from the host.
  it('should list every key of the section', () => {
    expect(PUSH_DEVICES_KEYS).toStrictEqual(['store', 'maxDevicesPerUser', 'idSecret'])
  })

  // A getter is run once, so it cannot show the validator one value and the service another.
  it('should read each key once', () => {
    let reads = 0
    const read = readPushDevicesOptions({
      store: InMemoryPushDeviceStore,
      get idSecret(): string {
        reads += 1
        return SECRET
      }
    })

    expect(read.idSecret).toBe(SECRET)
    expect(read.idSecret).toBe(SECRET)
    expect(reads).toBe(1)
  })

  // The bounds are inclusive.
  it.each([1, 100])('should accept maxDevicesPerUser %d', (max) => {
    expect(() => validatePushDevicesOptions(options({ maxDevicesPerUser: max }))).not.toThrow()
  })

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['no store', { store: undefined }, /push\.devices\.store is required/],
    ['no secret', { idSecret: undefined }, /idSecret must be a string of at least 32 bytes/],
    ['a short secret', { idSecret: 's'.repeat(31) }, /at least 32 bytes/],
    ['a secret that is not a string', { idSecret: Buffer.alloc(32) }, /at least 32 bytes/],
    ['a bound of zero', { maxDevicesPerUser: 0 }, /maxDevicesPerUser/],
    ['a bound over the ceiling', { maxDevicesPerUser: 101 }, /at most 100, got 101/],
    ['a fractional bound', { maxDevicesPerUser: 1.5 }, /maxDevicesPerUser/]
  ])('should refuse %s at boot', (_case, change, message) => {
    expect(() => validatePushDevicesOptions(options(change))).toThrow(message)
  })

  // A refused secret is still a secret.
  it('should not quote the secret it refuses', () => {
    expect(() => validatePushDevicesOptions(options({ idSecret: 'hunter2' }))).not.toThrow(
      /hunter2/
    )
  })

  // The section itself has to be an object.
  it('should refuse a section that is not an object', () => {
    expect(() => validatePushDevicesOptions(null as never)).toThrow(/push\.devices/)
  })

  // The bytes are counted, not the characters.
  it('should count the secret in bytes', () => {
    expect(() => validatePushDevicesOptions(options({ idSecret: 'é'.repeat(16) }))).not.toThrow()
  })

  // The id is the HMAC of the tenant and the token, a NUL between them, cut to 16 hex characters.
  it('should derive the deviceId from the tenant and the token under the secret', () => {
    const { deviceIdOf, maxDevicesPerUser } = resolvePushDevices(
      options({ maxDevicesPerUser: undefined })
    )
    const expected = createHmac('sha256', SECRET)
      .update('tenant-a\0token-one')
      .digest('hex')
      .slice(0, 16)

    expect(maxDevicesPerUser).toBe(10)
    expect(deviceIdOf('tenant-a', 'token-one')).toBe(expected)
    expect(deviceIdOf('tenant-a', 'token-two')).not.toBe(expected)
  })

  // One token in two tenants is two ids, so an id cannot correlate a device across tenants.
  it('should give a token another deviceId in another tenant', () => {
    const { deviceIdOf } = resolvePushDevices(options())

    expect(deviceIdOf('tenant-a', 'token-one')).not.toBe(deviceIdOf('tenant-b', 'token-one'))
    expect(deviceIdOf('tenant-a', 'token-one')).toBe(deviceIdOf('tenant-a', 'token-one'))
  })

  // Another secret is another id, and the resolved value carries no secret to serialize.
  it('should key the deviceId and keep the secret out of the resolved value', () => {
    const one = resolvePushDevices(options())
    const two = resolvePushDevices(options({ idSecret: 'z'.repeat(32) }))

    expect(one.deviceIdOf('t', 'a')).not.toBe(two.deviceIdOf('t', 'a'))
    expect(JSON.stringify(one)).toBe('{"maxDevicesPerUser":10}')
  })
})

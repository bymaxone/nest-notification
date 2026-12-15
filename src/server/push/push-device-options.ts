/**
 * @fileoverview The `push.devices` option: read once, validated and resolved.
 * @layer application
 */

import { assertIntegerAtLeast, assertObject, received } from '../config/option-numbers'
import type { PushDevicesOptions } from '../interfaces/push-device.interface'
import { hmacSha256Hex } from '../utils/captured-crypto'
import { readOptionKeys } from '../utils/read-options'

// Read from the global once, when the module loads, as the code digest does.
const bytesOf = Buffer.from

/** The devices a user keeps when the option does not say. */
export const DEFAULT_MAX_DEVICES = 10

/** The most devices a user can be configured to keep. */
export const MAX_DEVICES_CEILING = 100

/** Shortest accepted `idSecret`, in bytes. */
export const MIN_ID_SECRET_BYTES = 32

/** Hex characters of a `deviceId`. */
export const DEVICE_ID_LENGTH = 16

/** Every key of the `push.devices` section. */
export const PUSH_DEVICES_KEYS = [
  'store',
  'maxDevicesPerUser',
  'idSecret'
] as const satisfies readonly (keyof PushDevicesOptions)[]

/** The resolved registry. The secret is held by a function, not as a property. */
export interface ResolvedPushDevices {
  maxDevicesPerUser: number
  /** The `deviceId` of a tenant's token. */
  deviceIdOf: (tenantId: string, token: string) => string
}

/**
 * @param devices - The section as the host gave it.
 * @returns A plain copy with each key read once.
 */
export function readPushDevicesOptions(devices: PushDevicesOptions): PushDevicesOptions {
  return readOptionKeys(devices, PUSH_DEVICES_KEYS)
}

/**
 * @param devices - The section, already read.
 * @throws Error Naming the option that is missing or out of bounds; never a value of `idSecret`.
 */
export function validatePushDevicesOptions(devices: PushDevicesOptions): void {
  assertObject('push.devices', devices)
  if (!devices.store) {
    throw new Error(
      "[BymaxNotificationModule] options.push.devices.store is required when 'devices' is configured"
    )
  }
  const secret: unknown = devices.idSecret
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < MIN_ID_SECRET_BYTES) {
    throw new Error(
      `[BymaxNotificationModule] options.push.devices.idSecret must be a string of at least ${String(MIN_ID_SECRET_BYTES)} bytes`
    )
  }
  const max: unknown = devices.maxDevicesPerUser
  assertIntegerAtLeast('push.devices.maxDevicesPerUser', max, 1)
  if ((max as number) > MAX_DEVICES_CEILING) {
    throw new Error(
      `[BymaxNotificationModule] options.push.devices.maxDevicesPerUser must be at most ${String(MAX_DEVICES_CEILING)}, got ${received(max)}`
    )
  }
}

/**
 * @param devices - The section, already validated.
 * @returns The bound with its default spelled out, and the `deviceId` function.
 */
export function resolvePushDevices(devices: PushDevicesOptions): ResolvedPushDevices {
  const key = bytesOf(devices.idSecret, 'utf8')
  return {
    maxDevicesPerUser: devices.maxDevicesPerUser ?? DEFAULT_MAX_DEVICES,
    // A tenant id holds no control character, so the NUL marks where it ends.
    deviceIdOf: (tenantId: string, token: string): string =>
      hmacSha256Hex(key, `${tenantId}\0`, token).slice(0, DEVICE_ID_LENGTH)
  }
}

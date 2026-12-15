/**
 * @fileoverview Holds what a device store answers to the shape the service reads.
 * @layer utils
 */

import type { PushDeviceView, PushPlatform } from '../../shared/types/push.types'
import type { PushDeviceScope } from '../interfaces/push-device.interface'
import { readName } from '../utils/read-options'
import { MAX_DEVICES_CEILING } from './push-device-options'

const PLATFORMS: readonly string[] = ['ios', 'android', 'web']

// Taken at load, so nothing replaced later decides which errors are the library's.
const apply = Reflect.apply
const LOADED_ADD = WeakSet.prototype.add
const LOADED_HAS = WeakSet.prototype.has
const refusals = new WeakSet<object>()

/**
 * @param thrown - Anything a read of the store ended with.
 * @returns `true` for the refusal of a wrong answer, whose text is the library's and quotes nothing
 * of the answer. The test is by identity: it runs no trap and no code of the value.
 */
export function isAnswerRefusal(thrown: unknown): thrown is TypeError {
  return apply(LOADED_HAS, refusals, [thrown])
}

/** The refusal of an answer of the wrong kind; the caller reports it as the store's failure. */
function refuse(): never {
  const refusal = new TypeError(
    'The push device store answered something that is not what was asked'
  )
  apply(LOADED_ADD, refusals, [refusal])
  throw refusal
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : refuse()
}

function platformOf(value: unknown): PushPlatform {
  return PLATFORMS.includes(value as string) ? (value as PushPlatform) : refuse()
}

function instant(value: unknown): number {
  return Number.isFinite(value) ? (value as number) : refuse()
}

/** One device of the pair asked about, its token turned into its id. */
function viewOf(
  entry: unknown,
  scope: PushDeviceScope,
  deviceIdOf: (tenantId: string, token: string) => string
): PushDeviceView {
  if (typeof entry !== 'object' || entry === null) {
    return refuse()
  }
  const read = (name: string): unknown => readName(entry, name)
  if (read('tenantId') !== scope.tenantId || read('userId') !== scope.userId) {
    return refuse()
  }
  const label = read('label')
  return {
    deviceId: deviceIdOf(scope.tenantId, text(read('token'))),
    platform: platformOf(read('platform')),
    ...(label === undefined ? {} : { label: text(label) }),
    registeredAt: instant(read('registeredAt')),
    lastSeenAt: instant(read('lastSeenAt'))
  }
}

/**
 * @param answer - What `listByUser` answered.
 * @param scope - Whose devices were asked for.
 * @param deviceIdOf - Turns a tenant's token into its id.
 * @returns The devices without their tokens, the most recently seen first.
 * @throws TypeError For anything that is not a list of devices of that pair.
 */
export function deviceViewsOf(
  answer: unknown,
  scope: PushDeviceScope,
  deviceIdOf: (tenantId: string, token: string) => string
): PushDeviceView[] {
  if (!Array.isArray(answer) || answer.length > MAX_DEVICES_CEILING) {
    return refuse()
  }
  return Array.from({ length: answer.length }, (_, index) =>
    viewOf(readName(answer, index), scope, deviceIdOf)
  ).sort((left, right) => right.lastSeenAt - left.lastSeenAt)
}

/**
 * @param answer - What a counting method answered.
 * @param atMost - The most devices the answer can name: a removal cannot remove more than it was asked to.
 * @returns The count.
 * @throws TypeError For anything that is not a non-negative safe integer of at most `atMost`.
 */
export function deviceCountOf(answer: unknown, atMost = Number.MAX_SAFE_INTEGER): number {
  return Number.isSafeInteger(answer) && (answer as number) >= 0 && (answer as number) <= atMost
    ? (answer as number)
    : refuse()
}

/**
 * @param answer - What `upsert` answered.
 * @returns Whether the token was new to its user.
 * @throws TypeError For anything but `{ isNew: boolean }`.
 */
export function upsertedOf(answer: unknown): boolean {
  if (typeof answer !== 'object' || answer === null) {
    return refuse()
  }
  const isNew = readName(answer, 'isNew')
  return typeof isNew === 'boolean' ? isNew : refuse()
}

/**
 * @param answer - What `remove` answered.
 * @returns Whether a device was removed.
 * @throws TypeError For anything but a boolean.
 */
export function removedOf(answer: unknown): boolean {
  return typeof answer === 'boolean' ? answer : refuse()
}

/**
 * @param answer - What `listByUser` answered.
 * @param scope - Whose devices were asked for.
 * @param deviceId - The device looked for.
 * @param deviceIdOf - Turns a tenant's token into its id.
 * @returns The token of that device, or `undefined` when the user holds none by that id. The token
 * goes no further than the call that removes it.
 * @throws TypeError For anything that is not a list of devices of that pair.
 */
export function tokenOfDevice(
  answer: unknown,
  scope: PushDeviceScope,
  deviceId: string,
  deviceIdOf: (tenantId: string, token: string) => string
): string | undefined {
  // The whole list is read and judged, as a read of it is: a wrong entry is the store's failure.
  deviceViewsOf(answer, scope, deviceIdOf)
  return (answer as unknown[])
    .map((entry) => text(readName(entry as object, 'token')))
    .find((token) => deviceIdOf(scope.tenantId, token) === deviceId)
}

/**
 * @param answer - What `listByUser` answered.
 * @param scope - Whose devices were asked for.
 * @param deviceIdOf - Turns a tenant's token into its id.
 * @returns The tokens of the user's devices, for the one call that sends to them. They go no
 * further than that call.
 * @throws TypeError For anything that is not a list of devices of that pair.
 */
export function deviceTokensOf(
  answer: unknown,
  scope: PushDeviceScope,
  deviceIdOf: (tenantId: string, token: string) => string
): string[] {
  // The whole list is read and judged, as a read of it is: a wrong entry is the store's failure.
  deviceViewsOf(answer, scope, deviceIdOf)
  return (answer as unknown[]).map((entry) => text(readName(entry as object, 'token')))
}

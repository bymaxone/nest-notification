/**
 * @fileoverview Holds what a device store answers to the shape the service reads.
 * @layer utils
 */

import type { PushDeviceView, PushPlatform } from '../../shared/types/push.types'
import type { PushDeviceScope } from '../interfaces/push-device.interface'
import { readName } from '../utils/read-options'
import { MAX_DEVICES_CEILING } from './push-device-options'

const PLATFORMS: readonly string[] = ['ios', 'android', 'web']

/**
 * The refusal of an answer of the wrong kind; the caller reports it as the store's failure. Its
 * text is the library's and quotes nothing of the answer, so it is safe to keep as a cause.
 */
export class PushDeviceAnswerError extends TypeError {}

function refuse(): never {
  throw new PushDeviceAnswerError(
    'The push device store answered something that is not what was asked'
  )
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
 * @returns The count.
 * @throws TypeError For anything that is not a non-negative safe integer.
 */
export function deviceCountOf(answer: unknown): number {
  return Number.isSafeInteger(answer) && (answer as number) >= 0 ? (answer as number) : refuse()
}

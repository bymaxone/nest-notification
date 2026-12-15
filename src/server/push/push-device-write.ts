/**
 * @fileoverview What a device store accepts to write, so no store keeps a record it could not read.
 * @layer utils
 */

import type { PushDevice } from '../interfaces/push-device-store.interface'
import { refuseInput } from '../utils/bounded-list'
import { MAX_PUSH_TOKEN_LENGTH } from '../utils/push-send-input'
import { assertIdentifies, isWellFormed } from '../utils/tenant-scope'
import { MAX_DEVICES_CEILING } from './push-device-options'

/** The most tokens one `removeMany` takes; a caller with more calls again. */
export const MAX_REMOVE_MANY_TOKENS = 500

/** The longest label a store keeps. */
const MAX_LABEL = 64

/**
 * Judges a device a store is about to write. A refusal names the field, never its value.
 *
 * @param owner - The store, named in the refusal.
 * @param device - The device.
 * @param maxDevices - The bound the user is left under.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for a field a read could not give back.
 */
export function assertDeviceWrite(owner: string, device: PushDevice, maxDevices: number): void {
  assertIdentifies(owner, 'userId', device.userId)
  assertIdentifies(owner, 'token', device.token)
  if (device.token.length > MAX_PUSH_TOKEN_LENGTH) {
    throw refuseInput(owner, 'token', `longer than ${String(MAX_PUSH_TOKEN_LENGTH)} characters`)
  }
  if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > MAX_DEVICES_CEILING) {
    throw refuseInput(owner, 'maxDevices', 'must be an integer from 1 to the ceiling')
  }
  if (!Number.isFinite(device.registeredAt) || !Number.isFinite(device.lastSeenAt)) {
    throw refuseInput(owner, 'registeredAt', 'and lastSeenAt must be finite numbers')
  }
  const { label } = device
  if (label !== undefined && (label.length > MAX_LABEL || !isWellFormed(label))) {
    throw refuseInput(owner, 'label', `must be well-formed and at most ${String(MAX_LABEL)} long`)
  }
}

/**
 * @param owner - The store, named in the refusal.
 * @param tokens - The tokens a `removeMany` was given.
 * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` for more than {@link MAX_REMOVE_MANY_TOKENS}.
 */
export function assertRemoveBatch(owner: string, tokens: readonly string[]): void {
  if (tokens.length > MAX_REMOVE_MANY_TOKENS) {
    throw refuseInput(owner, 'tokens', `more than ${String(MAX_REMOVE_MANY_TOKENS)} at once`)
  }
}

/**
 * @fileoverview Calls the push device store and reads its answer, as the store's failure.
 * @layer utils
 */

import { NotificationException } from '../errors/notification-exception'
import type { IPushDeviceStore } from '../interfaces/push-device-store.interface'
import { readHostName } from '../utils/host-name'
import { assertStandardRealmRoot, checkedAwait } from '../utils/realm-root'
import { isAnswerRefusal } from './push-device-answer'

/** The store's name as the host supplied it, bounded for a log line or an error. */
export function storeNameOf(store: IPushDeviceStore): string {
  return readHostName(() => store.name)
}

/**
 * Calls the store and reads its answer; any failure of either is the store's. A store's error is
 * not attached: its message or stack can quote a token, and a logger that walks causes prints it.
 *
 * @param store - The configured device store.
 * @param owner - The component that asks, for a realm refusal.
 * @param call - The store method to call.
 * @param read - Judges the answer; throws for one that is not what was asked.
 * @returns What `read` made of the answer.
 * @throws NotificationException `PUSH_DEVICE_STORE_UNAVAILABLE`.
 */
export async function askDeviceStore<T>(
  store: IPushDeviceStore,
  owner: string,
  call: (store: IPushDeviceStore) => Promise<unknown>,
  read: (answer: unknown) => T
): Promise<T> {
  let result: T | undefined
  let failure: { cause?: TypeError } | undefined
  try {
    result = read(await checkedAwait(call(store), owner))
  } catch (error) {
    failure = isAnswerRefusal(error) ? { cause: error } : {}
  }
  assertStandardRealmRoot(owner)
  if (failure) {
    throw new NotificationException(
      'PUSH_DEVICE_STORE_UNAVAILABLE',
      { providerName: storeNameOf(store) },
      failure
    )
  }
  return result as T
}

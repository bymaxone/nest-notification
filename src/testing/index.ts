/**
 * @fileoverview Public surface of the `./testing` subpath.
 * @layer testing
 *
 * Test-time helpers for consumers who implement this library's extension
 * points. Nothing here is imported by the runtime entries, so a production
 * bundle never pulls it in.
 */

export { otpStorageContract } from './otp-storage-contract'
export type {
  OtpStorageContractCase,
  OtpStorageContractOptions,
  OtpStorageFactory
} from './otp-storage-contract'
export { notificationPreferenceStoreContract } from './preference-store-contract'
export type {
  PreferenceStoreContractCase,
  PreferenceStoreFactory
} from './preference-store-contract'
export { inboxStoreContract } from './inbox-store-contract'
export type { InboxStoreContractCase, InboxStoreFactory } from './inbox-store-contract'
export { pushDeviceStoreContract } from './push-device-store-contract'
export type {
  PushDeviceStoreContractCase,
  PushDeviceStoreFactory
} from './push-device-store-contract'
export { notificationLogReaderContract } from './notification-log-reader-contract'
export type {
  NotificationLogReaderContractCase,
  NotificationLogReaderFactory,
  NotificationLogReaderUnderTest
} from './notification-log-reader-contract'

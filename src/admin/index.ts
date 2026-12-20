/**
 * @fileoverview Public entry point of the admin subpath (`@bymax-one/nest-notification/admin`).
 * @layer api
 *
 * An operator console's service: configuration, delivery lists, templates, previews and a test send. The main
 * entry never imports this one, so a host that does not use it loads none of it.
 */

export { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
export { NotificationAdminService } from './notification-admin.service'
export {
  BYMAX_NOTIFICATION_ADMIN_OPTIONS,
  PREVIEW_CONTENT_SECURITY_POLICY
} from './admin.constants'
export { InMemoryTestSendThrottle } from './in-memory-test-send-throttle'
export type { InMemoryTestSendThrottleOptions } from './in-memory-test-send-throttle'
export { RedisTestSendThrottle } from './redis-test-send-throttle'
export type { ITestSendThrottle } from './test-send-throttle'
export type {
  AdminCredentialState,
  AdminDeliveryChannel,
  AdminDeliveryFilters,
  AdminDeliveryResult,
  AdminDeliverySource,
  AdminListDeliveriesInput,
  AdminListPlatformDeliveriesInput,
  AdminOtpPurpose,
  AdminPreviewInput,
  AdminPushDeviceTenant,
  AdminSendTestInput,
  AdminSendTestPlatformInput,
  AdminSendTestResult,
  AdminTemplate,
  AdminTemplateList,
  DeliveryPage,
  DeliveryRecord,
  NotificationAdminAsyncOptions,
  NotificationAdminConfig,
  NotificationAdminOptions,
  NotificationAdminTestSendOptions,
  TemplatePreview
} from './admin.types'

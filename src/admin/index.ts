/**
 * @fileoverview Public entry point of the admin subpath (`@bymax-one/nest-notification/admin`).
 * @layer api
 *
 * Reads for an operator console: configuration, delivery lists, templates and previews. The main
 * entry never imports this one, so a host that does not use it loads none of it.
 */

export { BymaxNotificationAdminModule } from './bymax-notification-admin.module'
export { NotificationAdminService } from './notification-admin.service'
export { PREVIEW_CONTENT_SECURITY_POLICY } from './admin.constants'
export type {
  AdminCredentialState,
  AdminDeliveryChannel,
  AdminDeliveryFilters,
  AdminDeliveryResult,
  AdminListDeliveriesInput,
  AdminOtpPurpose,
  AdminPreviewInput,
  AdminTemplate,
  AdminTemplateList,
  DeliveryPage,
  DeliveryRecord,
  NotificationAdminAsyncOptions,
  NotificationAdminConfig,
  NotificationAdminOptions,
  TemplatePreview
} from './admin.types'

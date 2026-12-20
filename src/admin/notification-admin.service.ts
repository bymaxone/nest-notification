/**
 * @fileoverview The notification module for an operator console: configuration, delivery lists,
 * templates and previews, which write and send nothing, and `sendTest`, which sends one test
 * message. It authorizes nothing.
 * @layer admin
 */

import { Inject, Injectable, Optional } from '@nestjs/common'

import {
  BYMAX_NOTIFICATION_EMAIL_PROVIDER,
  BYMAX_NOTIFICATION_LOG_REPOSITORY,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_OTP_STORAGE,
  BYMAX_NOTIFICATION_PUSH_PROVIDER,
  BYMAX_NOTIFICATION_TEMPLATE_RENDERER,
  EmailService,
  NoOpNotificationLogRepository,
  NotificationException,
  PushDeviceService,
  PushService
} from '@bymax-one/nest-notification'
import type {
  IEmailProvider,
  IEmailTemplateRenderer,
  INotificationLogReader,
  INotificationLogRepository,
  IOtpStorage,
  IPushProvider,
  NotificationLogQuery,
  PushDeviceCount,
  ResolvedNotificationOptions
} from '@bymax-one/nest-notification'

import { buildConfig } from './admin-config'
import type { AdminSources } from './admin-config'
import { issueCursor, openCursor } from './admin-cursor'
import type { CursorScope } from './admin-cursor'
import { withDeadline } from './admin-deadline'
import { toDeliveryRecord, verbsFor } from './admin-delivery'
import type { ResolvedAdminOptions } from './admin-options'
import { sendTest, sendTestPlatform } from './admin-send-test'
import type { SendTestSources } from './admin-send-test'
import { listTemplates, previewTemplate } from './admin-templates'
import { assertSource, assertTenantId, checkDeliveryFilters } from './admin-validation'
import { BYMAX_NOTIFICATION_ADMIN_OPTIONS } from './admin.constants'
import type {
  AdminDeliveryFilters,
  AdminDeliverySource,
  AdminListDeliveriesInput,
  AdminListPlatformDeliveriesInput,
  AdminPreviewInput,
  AdminPushDeviceTenant,
  AdminSendTestInput,
  AdminSendTestPlatformInput,
  AdminSendTestResult,
  AdminTemplateList,
  DeliveryPage,
  NotificationAdminConfig,
  TemplatePreview
} from './admin.types'

/** A provider Nest left out of an optional injection is `undefined`; the readers expect `null`. */
function orNull<T>(value: T | null | undefined): T | null {
  return value ?? null
}

/** Whether a repository can be read: it is not the no-op one and has a `query`. */
function isReader(
  repository: INotificationLogRepository | null
): repository is INotificationLogRepository & INotificationLogReader {
  return (
    repository !== null &&
    !(repository instanceof NoOpNotificationLogRepository) &&
    typeof Reflect.get(repository, 'query') === 'function'
  )
}

/** Whether a readable repository also reads the platform's own entries. */
function isPlatformReader(
  repository: INotificationLogRepository | null
): repository is INotificationLogRepository & Required<INotificationLogReader> {
  return (
    isReader(repository) && typeof Reflect.get(repository, 'listPlatformEntries') === 'function'
  )
}

/**
 * The notification module for an operator. The library ships no authorization: guard every route
 * that calls this service, guard `listDeliveriesPlatform` as a platform route, and know that
 * `sendTest` sends mail.
 */
@Injectable()
export class NotificationAdminService {
  constructor(
    @Inject(BYMAX_NOTIFICATION_ADMIN_OPTIONS) private readonly options: ResolvedAdminOptions,
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly resolved: Readonly<ResolvedNotificationOptions>,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_EMAIL_PROVIDER)
    private readonly emailProvider: IEmailProvider | null,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_OTP_STORAGE)
    private readonly otpStorage: IOtpStorage | null,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_PUSH_PROVIDER)
    private readonly pushProvider: IPushProvider | null,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_LOG_REPOSITORY)
    private readonly logRepository: INotificationLogRepository | null,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_TEMPLATE_RENDERER)
    private readonly renderer: IEmailTemplateRenderer | null,
    @Optional() @Inject(PushService) private readonly pushService: PushService | null,
    @Optional() @Inject(EmailService) private readonly emailService: EmailService | null,
    @Optional() @Inject(PushDeviceService) private readonly pushDevices: PushDeviceService | null
  ) {}

  /** What the module is configured with: presence, names and numbers, never a credential. */
  describeConfig(): Promise<NotificationAdminConfig> {
    return withDeadline(
      this.options.timeoutMs,
      () => buildConfig(this.sources(), this.options),
      'config'
    )
  }

  /**
   * One tenant's deliveries, newest first.
   * @throws NotificationException `INVALID_QUERY`, `LIMIT_EXCEEDED`,
   *   `DELIVERY_LOG_NOT_CONFIGURED`, `STORE_UNAVAILABLE`.
   */
  async listDeliveries(input: AdminListDeliveriesInput): Promise<DeliveryPage> {
    const tenantId = assertTenantId(Reflect.get(Object(input), 'tenantId'))
    return this.deliveries(tenantId, 'tenants', input)
  }

  /**
   * Every tenant's deliveries, newest first; each record carries its `tenantId`. With
   * `source: 'platform'` it lists what the platform sent itself instead, each record with
   * `tenantId: null`. This is a platform-wide read: the host must authorize it as one.
   * @throws NotificationException `INVALID_QUERY`, `LIMIT_EXCEEDED`, `DELIVERY_LOG_NOT_CONFIGURED`
   *   (also for `source: 'platform'` on a reader without `listPlatformEntries`), `STORE_UNAVAILABLE`.
   */
  async listDeliveriesPlatform(input: AdminListPlatformDeliveriesInput): Promise<DeliveryPage> {
    return this.deliveries(null, assertSource(Reflect.get(Object(input), 'source')), input)
  }

  /** The templates the renderer lists, or `isSupported: false` when it cannot list them. */
  listTemplates(): Promise<AdminTemplateList> {
    return withDeadline(
      this.options.timeoutMs,
      () => listTemplates(orNull(this.renderer)),
      'template_renderer'
    )
  }

  /** Renders one template for an operator to look at. Nothing is sent and nothing is written. */
  previewTemplate(input: AdminPreviewInput): Promise<TemplatePreview> {
    return withDeadline(
      this.options.timeoutMs,
      (deadline) =>
        previewTemplate(
          orNull(this.renderer),
          input,
          this.resolved.global.defaultLocale,
          this.options,
          deadline
        ),
      'template_renderer'
    )
  }

  /**
   * Sends one template to one address as a test: the subject is prefixed `[TEST] `, the send is
   * audited with `actorUserId` and `metadata.isTest`, and one administrator sends one test per
   * `testSend.cooldownSeconds`. The cooldown is the only bound this library puts on it.
   *
   * Authorization is the host's: guard the route, take `tenantId` and `actorUserId` from the
   * authenticated principal, and pass the administrator's own verified address as `to`.
   * @throws NotificationException `TEST_SEND_NOT_CONFIGURED`, `INVALID_QUERY`, `LIMIT_EXCEEDED`,
   *   `EMAIL_INVALID_RECIPIENT`, `TEST_SEND_COOLDOWN_ACTIVE`, `STORE_UNAVAILABLE`, and the refusals
   *   of `EmailService.sendTemplate`.
   */
  sendTest(input: AdminSendTestInput): Promise<AdminSendTestResult> {
    return sendTest(this.testSources(), input)
  }

  /** What a test send needs from the module. */
  private testSources(): SendTestSources {
    return {
      options: this.options,
      email: orNull(this.emailService),
      logRepository: orNull(this.logRepository),
      defaultLocale: this.resolved.global.defaultLocale
    }
  }

  /**
   * Sends one template to one address as a test of the platform itself, which has no tenant: the
   * send is audited with `tenantId: null` and `metadata.isTest`, and one administrator sends one such
   * test per `testSend.cooldownSeconds`, apart from the tests of any tenant. Read it back with
   * `listDeliveriesPlatform({ source: 'platform' })`.
   *
   * Authorization is the host's: guard the route as a platform route, take `actorUserId` from the
   * authenticated principal, and pass the administrator's own verified address as `to`.
   * @throws NotificationException the same as {@link NotificationAdminService.sendTest}, except that
   *   there is no tenant to refuse.
   */
  sendTestPlatform(input: AdminSendTestPlatformInput): Promise<AdminSendTestResult> {
    return sendTestPlatform(this.testSources(), input)
  }

  /**
   * How many push devices one tenant has registered; `null` while `push.devices` is not configured.
   * The count carries no device, token or user.
   * @throws NotificationException `INVALID_QUERY`, `PUSH_DEVICE_STORE_UNAVAILABLE`, `STORE_UNAVAILABLE`.
   */
  async getPushDeviceCounts(input: AdminPushDeviceTenant): Promise<PushDeviceCount | null> {
    const tenantId = assertTenantId(Reflect.get(Object(input), 'tenantId'))
    const devices = this.deviceRegistry()
    if (devices === null) {
      return null
    }
    return withDeadline(
      this.options.timeoutMs,
      (deadline) => deadline.step(() => devices.count({ tenantId })),
      'push_device_store'
    )
  }

  /**
   * How many push devices the store holds across tenants; `null` while `push.devices` is not
   * configured. A platform-wide read: the host must authorize it as one. The answer may be
   * approximate, depending on the store.
   * @throws NotificationException `PUSH_DEVICE_STORE_UNAVAILABLE`, `STORE_UNAVAILABLE`.
   */
  async getPushDeviceCountsPlatform(): Promise<PushDeviceCount | null> {
    const devices = this.deviceRegistry()
    if (devices === null) {
      return null
    }
    return withDeadline(
      this.options.timeoutMs,
      (deadline) => deadline.step(() => devices.countPlatform()),
      'push_device_store'
    )
  }

  /** The device service, or `null` while `push.devices` is not configured. */
  private deviceRegistry(): PushDeviceService | null {
    return this.resolved.push?.devices === undefined ? null : orNull(this.pushDevices)
  }

  /** The delivery list of one scope. */
  private async deliveries(
    tenantId: string | null,
    source: AdminDeliverySource,
    input: AdminDeliveryFilters
  ): Promise<DeliveryPage> {
    const { cursor, ...query } = checkDeliveryFilters(input, this.options)
    const repository = orNull(this.logRepository)
    if (!isReader(repository) || (source === 'platform' && !isPlatformReader(repository))) {
      throw new NotificationException('DELIVERY_LOG_NOT_CONFIGURED')
    }
    const scope: CursorScope = { tenantId, source, query }
    const readerCursor = cursor === undefined ? undefined : openCursor(scope, cursor)
    return withDeadline(
      this.options.timeoutMs,
      async (deadline) => {
        const read: Omit<NotificationLogQuery, 'tenantId'> = {
          entryClass: 'delivery',
          channels: query.channel === undefined ? ['email', 'push', 'otp'] : [query.channel],
          verbs: verbsFor(query.result),
          ...(query.template === undefined ? {} : { purpose: query.template }),
          from: query.from,
          to: query.to,
          limit: query.limit,
          ...(readerCursor === undefined ? {} : { cursor: readerCursor })
        }
        const page = await deadline.step(() =>
          source === 'platform' && isPlatformReader(repository)
            ? repository.listPlatformEntries(read)
            : repository.query({ ...read, tenantId })
        )
        const items = page.items.flatMap(
          (entry) => toDeliveryRecord(entry, tenantId === null) ?? []
        )
        return {
          items,
          nextCursor: page.nextCursor === null ? null : issueCursor(scope, page.nextCursor)
        }
      },
      'delivery_log'
    )
  }

  /** What the config builder reads. */
  private sources(): AdminSources {
    return {
      resolved: this.resolved,
      emailProvider: orNull(this.emailProvider),
      otpStorage: orNull(this.otpStorage),
      pushProvider: orNull(this.pushProvider),
      pushObservation: this.pushService?.getCredentialObservation() ?? null,
      logRepository: orNull(this.logRepository),
      isLogReadable: isReader(orNull(this.logRepository)),
      isPlatformLogReadable: isPlatformReader(orNull(this.logRepository))
    }
  }
}

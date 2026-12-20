/**
 * @fileoverview Public types of the admin subpath.
 * @layer admin
 */

import type { DynamicModule, FactoryProvider } from '@nestjs/common'

import type { NotificationHealthOptions } from '../observability/notification-health.indicator'
import type { ITestSendThrottle } from './test-send-throttle'

/** The channels a delivery list covers. */
export type AdminDeliveryChannel = 'email' | 'push' | 'otp'

/** What a delivery record says happened. */
export type AdminDeliveryResult = 'sent' | 'failed'

/** Options of {@link BymaxNotificationAdminModule}; every one has a default. */
export interface NotificationAdminOptions {
  /** Register the service for every module. Default `false`. */
  readonly isGlobal?: boolean
  /** The widest `from`-to-`to` window, in ms. Default 604,800,000 (seven days). */
  readonly maxWindowMs?: number
  /** The page size when none is given. Default 50. */
  readonly defaultLimit?: number
  /** The largest page size, never above `MAX_LOG_PAGE_SIZE`. Default 100. */
  readonly maxLimit?: number
  /** The largest preview document, in bytes. Default 262,144. */
  readonly maxPreviewBytes?: number
  /** The longest any read may take, in ms. Default 5,000. */
  readonly timeoutMs?: number
  /** How long a reachability answer is kept, shared with the health indicator. */
  readonly health?: NotificationHealthOptions
  /**
   * Turns `sendTest` on. Without it, `sendTest` throws `notification.test_send_not_configured` and
   * sends nothing.
   */
  readonly testSend?: NotificationAdminTestSendOptions
}

/** The `testSend` option: where the per-administrator slot lives, and for how long it is held. */
export interface NotificationAdminTestSendOptions {
  /** `RedisTestSendThrottle` or `InMemoryTestSendThrottle`, or the host's own. */
  readonly store: ITestSendThrottle
  /** Seconds between two test sends of one administrator, 1 to 3,600. Default 60. */
  readonly cooldownSeconds?: number
}

/** Options of {@link BymaxNotificationAdminModule.forRootAsync}. */
export interface NotificationAdminAsyncOptions {
  readonly imports?: NonNullable<DynamicModule['imports']>
  readonly inject?: NonNullable<FactoryProvider['inject']>
  readonly isGlobal?: boolean
  readonly useFactory: (
    ...args: never[]
  ) => NotificationAdminOptions | Promise<NotificationAdminOptions>
}

/** The credential state of the push provider: `missing` when push is not configured, else what the sends have shown. */
export type AdminCredentialState = 'ok' | 'refused' | 'missing'

/** One purpose of the OTP channel, resolved. */
export interface AdminOtpPurpose {
  readonly purpose: string
  readonly length: number
  readonly codeType: string
  readonly ttlSeconds: number
  readonly maxAttempts: number
  readonly resendCooldownSeconds: number
  readonly isCanonical: boolean
}

/** What the module is configured with: presence, names and numbers, never a credential. */
export interface NotificationAdminConfig {
  readonly email: {
    readonly isConfigured: boolean
    readonly provider: string | null
    readonly isProviderConfigured: boolean
    readonly isReachable: boolean | null
    readonly defaultFromDomain: string | null
    readonly maxRecipients: number | null
    readonly maxAttachmentBytes: number | null
  }
  readonly otp: {
    readonly isConfigured: boolean
    readonly storage: string | null
    readonly isCodeDigestEnabled: boolean
    readonly isStrictPurposes: boolean
    readonly isConsumeOnVerify: boolean
    readonly defaults: {
      readonly length: number
      readonly codeType: string
      readonly ttlSeconds: number
      readonly maxAttempts: number
      readonly resendCooldownSeconds: number
    } | null
    readonly purposes: readonly AdminOtpPurpose[]
  }
  readonly push: {
    readonly isConfigured: boolean
    readonly provider: string | null
    /** `null`: no send observed in this process. */
    readonly credentialState: AdminCredentialState | null
    readonly lastAcceptedAt: number | null
    readonly lastRefusedAt: number | null
    readonly defaultTtlSeconds: number | null
    /** The device registry: `maxDevicesPerUser` is `null` while it is not configured. */
    readonly devices: {
      readonly isConfigured: boolean
      readonly maxDevicesPerUser: number | null
    }
  }
  readonly deliveryLog: {
    readonly isReadable: boolean
    /** Whether the platform's own deliveries can be read: the reader has `listPlatformEntries`. */
    readonly isPlatformReadable: boolean
    readonly repository: string
    readonly retentionSeconds: number | null
    readonly maxEntriesPerTenant: number | null
  }
  /** Seconds one administrator waits between test sends; `null` while `sendTest` is not configured. */
  readonly testSendCooldownSeconds: number | null
  readonly bounds: {
    readonly maxWindowMs: number
    readonly defaultLimit: number
    readonly maxLimit: number
    readonly maxPreviewBytes: number
    readonly timeoutMs: number
  }
}

/** The tenant whose push devices are counted. */
export interface AdminPushDeviceTenant {
  readonly tenantId: string
}

/** The filters every delivery list shares. */
export interface AdminDeliveryFilters {
  readonly channel?: AdminDeliveryChannel
  readonly result?: AdminDeliveryResult
  readonly template?: string
  /** Epoch ms, included. */
  readonly from: number
  /** Epoch ms, excluded. */
  readonly to: number
  readonly limit?: number
  /** The `nextCursor` of the previous page of the same query, nothing else. */
  readonly cursor?: string
}

/** The argument of {@link NotificationAdminService.listDeliveries}. */
export interface AdminListDeliveriesInput extends AdminDeliveryFilters {
  readonly tenantId: string
}

/** Whose deliveries a platform listing reads: every tenant's, or the platform's own. */
export type AdminDeliverySource = 'tenants' | 'platform'

/** The argument of {@link NotificationAdminService.listDeliveriesPlatform}. */
export interface AdminListPlatformDeliveriesInput extends AdminDeliveryFilters {
  /**
   * `'tenants'` (the default): the deliveries of every tenant, each carrying its `tenantId`.
   * `'platform'`: the deliveries the platform sent itself, each with `tenantId: null`.
   */
  readonly source?: AdminDeliverySource
}

/** One delivery, as an operator sees it. */
export interface DeliveryRecord {
  readonly at: number
  readonly channel: AdminDeliveryChannel
  readonly template: string | null
  readonly maskedRecipient: string
  readonly result: AdminDeliveryResult
  readonly durationMs: number | null
  readonly errorCode: string | null
  readonly provider: string
  readonly deliveryStatus: number | null
  /** Push failures by reason, `null` while the audit entry records none. */
  readonly pushReasons: Readonly<Record<string, number>> | null
  /**
   * Set on a platform listing only: the tenant of the delivery, or `null` for one the platform sent
   * itself (`source: 'platform'`).
   */
  readonly tenantId?: string | null
}

/** A page of {@link DeliveryRecord}. */
export interface DeliveryPage {
  readonly items: readonly DeliveryRecord[]
  /** `null` on the last page. */
  readonly nextCursor: string | null
}

/** One registered template, as the renderer lists it. */
export interface AdminTemplate {
  readonly key: string
  readonly locales: readonly string[]
  readonly name: string
  readonly whenSent: string | null
  readonly variables: readonly { readonly name: string; readonly sample: string }[]
  readonly subject: string
}

/** The answer of {@link NotificationAdminService.listTemplates}. */
export interface AdminTemplateList {
  readonly items: readonly AdminTemplate[]
  /** `false` when the renderer cannot list its templates. */
  readonly isSupported: boolean
}

/** The argument of {@link NotificationAdminService.previewTemplate}. */
export interface AdminPreviewInput {
  readonly key: string
  readonly locale?: string
  readonly variables?: Readonly<Record<string, string>>
}

/** The argument of {@link NotificationAdminService.sendTest}. */
export interface AdminSendTestInput {
  /** The tenant, from the authenticated principal. */
  readonly tenantId: string
  /** The administrator acting, from the authenticated principal; audited and rate-limited. */
  readonly actorUserId: string
  /**
   * Exactly one mailbox: the administrator's own verified address, from the authenticated
   * principal, never from the request body.
   */
  readonly to: string
  /** The template key. */
  readonly key: string
  readonly locale?: string
  readonly variables?: Readonly<Record<string, string>>
}

/** The argument of {@link NotificationAdminService.sendTestPlatform}. */
export interface AdminSendTestPlatformInput {
  /** The administrator acting, from the authenticated principal; audited and rate-limited. */
  readonly actorUserId: string
  /**
   * Exactly one mailbox: the administrator's own verified address, from the authenticated
   * principal, never from the request body.
   */
  readonly to: string
  /** The template key. */
  readonly key: string
  readonly locale?: string
  readonly variables?: Readonly<Record<string, string>>
}

/** What the provider answered to a test send. */
export interface AdminSendTestResult {
  readonly messageId: string
}

/** A rendered template for an operator to look at; nothing was sent. */
export interface TemplatePreview {
  /** Plain text: show it as text, never put it in `innerHTML`. */
  readonly subject: string
  /** A complete document for `<iframe sandbox="" srcdoc>`. */
  readonly html: string
  /** Plain text: show it as text, never put it in `innerHTML`. */
  readonly text: string | null
  readonly locale: string
  readonly usedVariables: readonly { readonly name: string; readonly value: string }[]
  /** The policy embedded in `html`, repeated for the response header. */
  readonly contentSecurityPolicy: string
  /** The `sandbox` attribute value the iframe needs: empty, no allowance. */
  readonly requiredSandbox: ''
}

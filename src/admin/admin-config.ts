/**
 * @fileoverview Describes what the module is configured with: presence, names and numbers, never a
 * credential, a secret, a mailbox or a URL.
 * @layer admin
 */

import { NOTIFICATION_PURPOSES } from '@bymax-one/nest-notification'
import type {
  IEmailProvider,
  INotificationLogRepository,
  IOtpStorage,
  IPushProvider,
  PushCredentialObservation,
  ResolvedNotificationOptions
} from '@bymax-one/nest-notification'

import { canVerify, verificationOf } from '../server/utils/transport-verification'
import type { ResolvedAdminOptions } from './admin-options'
import type { AdminCredentialState, AdminOtpPurpose, NotificationAdminConfig } from './admin.types'

/** What the service was given; any provider or store is `null` when its channel is absent. */
export interface AdminSources {
  readonly resolved: Readonly<ResolvedNotificationOptions>
  readonly emailProvider: IEmailProvider | null
  readonly otpStorage: IOtpStorage | null
  readonly pushProvider: IPushProvider | null
  readonly pushObservation: PushCredentialObservation | null
  readonly logRepository: INotificationLogRepository | null
  readonly isLogReadable: boolean
  readonly isPlatformLogReadable: boolean
}

/** The domain of a `From` value: what follows its last `@`, kept only when it is a hostname. */
export function domainOf(defaultFrom: string): string | null {
  const at = defaultFrom.lastIndexOf('@')
  if (at === -1) {
    return null
  }
  const domain = defaultFrom
    .slice(at + 1)
    .replace(/>\s*$/, '')
    .trim()
  return /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(domain) ? domain.toLowerCase() : null
}

/** Whether a provider says it is configured; a throwing provider counts as not. */
function isProviderConfigured(provider: { isConfigured(): boolean } | null): boolean {
  try {
    return provider?.isConfigured() === true
  } catch {
    return false
  }
}

/** The email section; reachability goes through the verification the health indicator shares. */
async function emailSection(
  sources: AdminSources,
  options: ResolvedAdminOptions
): Promise<NotificationAdminConfig['email']> {
  const { resolved, emailProvider } = sources
  const isReachable =
    emailProvider !== null && canVerify(emailProvider)
      ? await verificationOf(emailProvider).isUp(options.verification)
      : null
  return {
    isConfigured: resolved.email !== undefined,
    provider: emailProvider?.name ?? null,
    isProviderConfigured: isProviderConfigured(emailProvider),
    isReachable,
    defaultFromDomain: resolved.email === undefined ? null : domainOf(resolved.email.defaultFrom),
    maxRecipients: resolved.email?.maxRecipients ?? null,
    maxAttachmentBytes: resolved.email?.maxAttachmentBytes ?? null
  }
}

/** The OTP section. */
function otpSection(sources: AdminSources): NotificationAdminConfig['otp'] {
  const otp = sources.resolved.otp
  if (otp === undefined) {
    return {
      isConfigured: false,
      storage: sources.otpStorage?.name ?? null,
      isCodeDigestEnabled: false,
      isStrictPurposes: false,
      isConsumeOnVerify: false,
      defaults: null,
      purposes: []
    }
  }
  const canonical: readonly string[] = Object.values(NOTIFICATION_PURPOSES)
  const names = [...new Set([...canonical, ...Object.keys(otp.perPurpose)])].sort()
  const purposes: AdminOtpPurpose[] = names.map((purpose) => ({
    purpose,
    ...otp.resolveForPurpose(purpose),
    isCanonical: canonical.includes(purpose)
  }))
  return {
    isConfigured: true,
    storage: sources.otpStorage?.name ?? null,
    isCodeDigestEnabled: otp.digestCode !== undefined,
    isStrictPurposes: otp.strictPurposes,
    isConsumeOnVerify: otp.consumeOnVerify,
    defaults: {
      length: otp.defaultLength,
      codeType: otp.defaultCodeType,
      ttlSeconds: otp.defaultTtlSeconds,
      maxAttempts: otp.defaultMaxAttempts,
      resendCooldownSeconds: otp.resendCooldownSeconds
    },
    purposes
  }
}

/**
 * What the sends have shown of the push credentials; `null` when none was observed, `missing` when
 * the channel is off or its provider says it has no credential.
 */
function credentialState(
  isConfigured: boolean,
  observation: PushCredentialObservation | null
): AdminCredentialState | null {
  if (!isConfigured) {
    return 'missing'
  }
  const accepted = observation?.lastAcceptedAt ?? null
  const refused = observation?.lastRefusedAt ?? null
  if (accepted === null && refused === null) {
    return null
  }
  return refused !== null && (accepted === null || refused > accepted) ? 'refused' : 'ok'
}

/** A bound a reader declares: a positive whole number, else `null`. */
function boundOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

/**
 * The bounds a reader declares, each `null` when it declares none or the declaration cannot be
 * read: a repository that fails here does not fail the description.
 */
function limitsOf(repository: INotificationLogRepository | null): {
  retentionSeconds: number | null
  maxEntriesPerTenant: number | null
} {
  try {
    const declared: unknown = Reflect.get(repository ?? {}, 'limits')
    const limits = typeof declared === 'object' && declared !== null ? declared : {}
    return {
      retentionSeconds: boundOf(Reflect.get(limits, 'retentionSeconds')),
      maxEntriesPerTenant: boundOf(Reflect.get(limits, 'maxEntriesPerTenant'))
    }
  } catch {
    return { retentionSeconds: null, maxEntriesPerTenant: null }
  }
}

/** The push section. */
function pushSection(sources: AdminSources): NotificationAdminConfig['push'] {
  const isConfigured = sources.resolved.push !== undefined
  const observation = sources.pushObservation
  return {
    isConfigured,
    provider: sources.pushProvider?.name ?? null,
    credentialState: credentialState(
      isConfigured && isProviderConfigured(sources.pushProvider),
      observation
    ),
    lastAcceptedAt: observation?.lastAcceptedAt ?? null,
    lastRefusedAt: observation?.lastRefusedAt ?? null,
    defaultTtlSeconds: sources.resolved.push?.defaultTtlSeconds ?? null,
    devices: {
      isConfigured: sources.resolved.push?.devices !== undefined,
      maxDevicesPerUser: sources.resolved.push?.devices?.maxDevicesPerUser ?? null
    }
  }
}

/**
 * Builds the configuration answer.
 * @param sources - What the service was given.
 * @param options - The resolved admin options.
 */
export async function buildConfig(
  sources: AdminSources,
  options: ResolvedAdminOptions
): Promise<NotificationAdminConfig> {
  return {
    email: await emailSection(sources, options),
    otp: otpSection(sources),
    push: pushSection(sources),
    deliveryLog: {
      isReadable: sources.isLogReadable,
      isPlatformReadable: sources.isPlatformLogReadable,
      repository: sources.logRepository?.name ?? 'none',
      ...limitsOf(sources.logRepository)
    },
    testSendCooldownSeconds: options.testSend?.cooldownSeconds ?? null,
    bounds: {
      maxWindowMs: options.maxWindowMs,
      defaultLimit: options.defaultLimit,
      maxLimit: options.maxLimit,
      maxPreviewBytes: options.maxPreviewBytes,
      timeoutMs: options.timeoutMs
    }
  }
}

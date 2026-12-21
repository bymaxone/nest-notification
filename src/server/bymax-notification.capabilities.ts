/**
 * @fileoverview What this package says about itself to a host that collects capability
 * contributions: the closed list of names, and the contributor the module registers.
 * @layer server
 *
 * The contract is declared here and not imported, so the published package depends on no other for
 * it, at run time or in its declarations. A spec holds these declarations to the real ones of
 * `@bymax-one/nest-core`, which only the tests depend on.
 *
 * The root module reports what its own options decide. Templates follow the email channel, and the
 * `./admin` and `./observability` subpaths are imported by the host and not configured here, so
 * the root cannot observe them truthfully and does not report them.
 */
import { Inject, Injectable, SetMetadata } from '@nestjs/common'

import {
  BYMAX_NOTIFICATION_LOG_REPOSITORY,
  BYMAX_NOTIFICATION_OPTIONS
} from './bymax-notification.constants'
import type { ResolvedNotificationOptions } from './config/resolved-options'
import type { INotificationLogRepository } from './interfaces/notification-log-repository.interface'
import { NoOpNotificationLogRepository } from './providers/no-op-notification-log.repository'

/** The version of this package, which the build writes in. */
declare const __PACKAGE_VERSION__: string

/**
 * Every capability name this package can contribute. The list is closed: it is never built from
 * configuration, a tenant, a route or any other runtime string.
 */
export const BYMAX_NOTIFICATION_CAPABILITIES = Object.freeze([
  'notification.email',
  'notification.otp',
  'notification.push',
  'notification.push.devices',
  'notification.deliveryLog',
  'notification.inbox',
  'notification.preferences'
] as const)

/** A name this package contributes. */
type NotificationCapabilityName = (typeof BYMAX_NOTIFICATION_CAPABILITIES)[number]

/**
 * The names a browser may be told about: the user-facing surfaces. Everything else is a delivery
 * channel or an operator concern, and none of it is public.
 */
const PUBLIC_CAPABILITIES: ReadonlySet<NotificationCapabilityName> = new Set([
  'notification.push.devices',
  'notification.inbox',
  'notification.preferences'
])

/** The metadata key a host reads to find a contributor. */
const CONTRIBUTOR_METADATA = 'bymax-one:capability-contributor'

/** The revision of the contract the contribution is written against. */
const CONTRACT_VERSION = 1

/** One feature a package reports. */
export interface NotificationCapabilityEntry {
  readonly name: string
  readonly isEnabled: boolean
  readonly isPublic?: boolean
}

/** What one contributor says about itself. */
export interface NotificationCapabilityContribution {
  readonly contractVersion: typeof CONTRACT_VERSION
  readonly package: string
  readonly version: string
  readonly capabilities: readonly NotificationCapabilityEntry[]
}

/** A provider that contributes capabilities. */
export interface NotificationCapabilityContributor {
  contributeCapabilities(): NotificationCapabilityContribution
}

/** The `create` the no-op repository runs, which every class that extends it inherits unless it overrides it. */
const NO_OP_CREATE = NoOpNotificationLogRepository.prototype.create

/**
 * Whether each name is on, in the order of the list. Nothing of the options is read beyond which
 * sections are present, and the delivery log is on only for a repository the host supplied, not
 * for the no-op default. What decides is the `create` the repository runs: a class that extends the no-op one and overrides it is a host repository, one that inherits it still discards.
 */
function enabledBy(
  options: Readonly<ResolvedNotificationOptions>,
  repository: INotificationLogRepository
): ReadonlyArray<readonly [NotificationCapabilityName, boolean]> {
  return [
    ['notification.email', options.email != null],
    ['notification.otp', options.otp != null],
    ['notification.push', options.push != null],
    ['notification.push.devices', options.push?.devices != null],
    ['notification.deliveryLog', repository.create !== NO_OP_CREATE],
    ['notification.inbox', options.inbox != null],
    ['notification.preferences', options.preferences != null]
  ]
}

/**
 * Contributes the capabilities of this package. Every name is reported, enabled or not, and only
 * the inbox, the preferences and the device registry are public: no security control is.
 */
@SetMetadata(CONTRIBUTOR_METADATA, BYMAX_NOTIFICATION_CAPABILITIES)
@Injectable()
export class NotificationCapabilitiesContributor implements NotificationCapabilityContributor {
  private readonly contribution: NotificationCapabilityContribution

  /**
   * Builds the contribution once. Only the names and flags are kept: no address, credential,
   * namespace or key of the options can reach it.
   *
   * @param options - The resolved module options.
   * @param repository - The delivery log repository the module resolved.
   */
  public constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS) options: Readonly<ResolvedNotificationOptions>,
    @Inject(BYMAX_NOTIFICATION_LOG_REPOSITORY) repository: INotificationLogRepository
  ) {
    this.contribution = Object.freeze({
      contractVersion: CONTRACT_VERSION,
      package: '@bymax-one/nest-notification',
      version: __PACKAGE_VERSION__,
      capabilities: Object.freeze(
        enabledBy(options, repository).map(([name, isEnabled]) =>
          Object.freeze({ name, isEnabled, isPublic: PUBLIC_CAPABILITIES.has(name) })
        )
      )
    })
  }

  /**
   * Say what this package provides. It is synchronous and never throws.
   *
   * @returns The same frozen contribution on every call.
   */
  public contributeCapabilities(): NotificationCapabilityContribution {
    return this.contribution
  }
}

/**
 * @fileoverview The readiness check of the email channel: the provider is configured, and a
 * transport that can be verified has been verified, once, with the answer kept for a while. It
 * never sends a message, and it reports `up` or `down` with no detail.
 * @layer observability
 */

import { BymaxHealthIndicator } from '@bymax-one/nest-core/health'
import type { HealthIndicatorResult, IHealthIndicator } from '@bymax-one/nest-core/health'
import { Inject, Injectable, Optional } from '@nestjs/common'

import { BYMAX_NOTIFICATION_EMAIL_PROVIDER } from '@bymax-one/nest-notification'
import type { IEmailProvider } from '@bymax-one/nest-notification'

import { assertTimerMs } from '../server/utils/timer-option'
import {
  DEFAULT_FAILURE_TTL_MS,
  DEFAULT_SUCCESS_TTL_MS,
  DEFAULT_TIMEOUT_MS,
  LOADED_CONSTRUCTOR,
  canVerify,
  type VerifiableProvider,
  promisesIntact,
  providerConfigured,
  replaceVerification,
  verificationOf
} from '../server/utils/transport-verification'
import { NOTIFICATION_HEALTH_NAME } from './constants'

const assignTo = Object.assign
const defineOwn = Object.defineProperty
const createBare = Object.create

/**
 * Reads one cache window of the options, or its default.
 *
 * @param value - What the host passed.
 * @param fallback - The default, used when nothing was passed.
 * @param option - The option's name, quoted in the refusal.
 * @returns The window, a positive safe integer.
 * @throws Error naming the option, never its value, when it is not a positive safe integer: an
 *   infinite window would trust one answer for good, and `NaN` would trust none.
 */
function windowOf(value: unknown, fallback: number, option: string): number {
  // `Number.isSafeInteger` is false for every value that is not a number.
  if (value !== undefined && !(Number.isSafeInteger(value) && (value as number) > 0)) {
    throw new Error(`NotificationHealthIndicator: ${option} must be a positive integer`)
  }
  return (value as number | undefined) ?? fallback
}

/** Injection token of the options of {@link NotificationHealthIndicator}. */
export const NOTIFICATION_HEALTH_OPTIONS = Symbol('NOTIFICATION_HEALTH_OPTIONS')

/** How the readiness check behaves; every field is optional. */
export interface NotificationHealthOptions {
  /** How long a successful verification is trusted, in milliseconds. Default `300000`. */
  readonly successTtlMs?: number
  /** How long a failed verification is trusted before the relay is tried again. Default `30000`. */
  readonly failureTtlMs?: number
  /**
   * The longest a verification may take, an integer from `1` to `2147483647`: a timer holds no
   * more. Keep it below the health indicator timeout of
   * `BymaxCoreModule` (`5000` by default), or the aggregator gives up first. Default `4000`.
   */
  readonly timeoutMs?: number
}

/**
 * Reports whether the email channel can be used: `down` when the provider says it is not
 * configured or the relay does not answer, `up` otherwise. A provider that cannot verify (the Resend
 * adapter, which would have to call the API) is `up` once it is configured, since that is all that
 * can be known without a network call.
 */
@BymaxHealthIndicator()
@Injectable()
export class NotificationHealthIndicator implements IHealthIndicator {
  readonly name = NOTIFICATION_HEALTH_NAME

  readonly #options: Required<NotificationHealthOptions>

  /**
   * @param provider - The email provider of the module, when the channel is configured.
   * @param options - The check's options.
   */
  constructor(
    @Optional()
    @Inject(BYMAX_NOTIFICATION_EMAIL_PROVIDER)
    private readonly provider?: IEmailProvider | null,
    @Optional()
    @Inject(NOTIFICATION_HEALTH_OPTIONS)
    options?: NotificationHealthOptions
  ) {
    const successTtlMs = windowOf(options?.successTtlMs, DEFAULT_SUCCESS_TTL_MS, 'successTtlMs')
    const failureTtlMs = windowOf(options?.failureTtlMs, DEFAULT_FAILURE_TTL_MS, 'failureTtlMs')
    assertTimerMs('NotificationHealthIndicator', 'timeoutMs', options?.timeoutMs)
    this.#options = {
      successTtlMs,
      failureTtlMs,
      timeoutMs: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
    }
    // This indicator's cache is the one the admin status reads for the same provider.
    if (provider instanceof Object) {
      replaceVerification(provider as VerifiableProvider)
    }
  }

  /**
   * Runs the check.
   *
   * @returns `{ status }` and nothing else.
   */
  check(): Promise<HealthIndicatorResult> {
    const answer = this.verdict()
    // The caller's `await` reads `constructor` of this promise and calls `then` unless it is %Promise%:
    // an own, fixed `constructor` makes that await native, so a realm the provider changed answers for nothing.
    const pinned = createBare(null) as PropertyDescriptor
    pinned.value = LOADED_CONSTRUCTOR
    defineOwn(answer, 'constructor', pinned)
    return answer
  }

  /** The check itself; the promise it returns is pinned by {@link NotificationHealthIndicator.check}. */
  private async verdict(): Promise<HealthIndicatorResult> {
    // Checked right before the await, which reads the promise's `constructor`: a realm that changed
    // the promises is answered with `down`, never with a forged `up`.
    const pending = this.isUp()
    const up = promisesIntact() && (await pending)
    // The last statement before the return: what ran since the await (a timer cleared, a handler
    // settled) is covered, and the object returned is built after the check with nothing between.
    if (promisesIntact()) {
      return { status: up ? 'up' : 'down' }
    }
    // Resolving with an object reads its `then`: one planted on the realm would answer for the
    // result, so the refusal is an object with no prototype, which has none to find.
    return assignTo(createBare(null) as HealthIndicatorResult, { status: 'down' })
  }

  /** Whether the channel can be used: no provider means there is nothing to check. */
  private async isUp(): Promise<boolean> {
    const provider = this.provider
    // The module provides `null` for an absent channel when it is registered asynchronously.
    if (provider === undefined || provider === null) {
      return true
    }
    if (!providerConfigured(provider)) {
      return false
    }
    if (!canVerify(provider)) {
      return true
    }
    const pending = verificationOf(provider as VerifiableProvider).isUp(this.#options)
    // Awaited here, not returned: returning a promise from an async function reads its `then`.
    const up = promisesIntact() && (await pending)
    return up
  }
}

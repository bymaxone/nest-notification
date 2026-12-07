/**
 * @fileoverview Opt-in audit interceptor for dispatch-shaped handler arguments.
 * @layer infrastructure
 *
 * Records one audit entry per intercepted dispatch — `verb: 'sent'` on success,
 * `verb: 'failed'` (with the error message) on rejection, then re-throws. The
 * tenant id of the entry is taken from `global.tenantIdResolver(request)` when
 * configured, in place of the `tenantId` of the dispatch payload. It governs the
 * entry only: the write comes after the handler ran, so no call is checked.
 * The dispatch is looked for among the context arguments, so under HTTP (request,
 * response, `next`) the body is not seen; `request` is always the first argument.
 * A tenant id that is not a string, is empty or is whitespace-only is refused on every
 * path that produces it (the resolver, the payload with no resolver, the payload when
 * the first argument is absent) instead of being recorded; a dispatch-shaped argument whose
 * payload `tenantId` is not a string is not recognised as a dispatch and is skipped.
 *
 * The entry NEVER carries the dispatched payload (an OTP `verify` payload holds a
 * guessed code) — only the channel, the masked recipient, the purpose/template,
 * and a fixed `providerName: '__interceptor__'` marker. Audit failures are
 * swallowed by default (`audit.swallowErrors`) so auditing can never crash the
 * request flow; a consumer that sets `swallowErrors: false` opts into propagation.
 *
 * NOT auto-registered — a consumer opts in explicitly, e.g.
 * `{ provide: APP_INTERCEPTOR, useClass: NotificationAuditInterceptor }`.
 */

import { Inject, Injectable, Logger } from '@nestjs/common'
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import { catchError, concatMap, from, map, throwError } from 'rxjs'
import type { Observable } from 'rxjs'

import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_OPTIONS
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationLogVerb
} from '../interfaces/notification-log-repository.interface'
import type { NotificationRequest } from '../interfaces/notification-module-options.interface'
import type { DispatchInput } from '../services/notification.service'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { describeError } from '../utils/describe-error'
import { maskAddressTokens } from '../utils/mask-in-text'
import { assertIdentifies, purposeProblem } from '../utils/tenant-scope'

/** Prefix quoted in guard failures raised by this interceptor. */
const INTERCEPTOR_NAME = 'NotificationAuditInterceptor'

/** Marker `providerName` distinguishing interceptor-level entries from service-level ones. */
const INTERCEPTOR_PROVIDER_NAME = '__interceptor__'

/** Coerces an unknown thrown value into a safe, message-only string. */
function toErrorMessage(error: unknown): string {
  return describeError(error)
}

/**
 * Records an audit entry when an argument of the execution context is a dispatch object,
 * as a microservice payload is. An HTTP request body is not seen.
 *
 * @example
 * ```ts
 * // app.module.ts
 * providers: [{ provide: APP_INTERCEPTOR, useClass: NotificationAuditInterceptor }]
 * ```
 */
@Injectable()
export class NotificationAuditInterceptor implements NestInterceptor {
  /** @internal */
  private readonly auditWarning = new AuditWriteWarning(
    new Logger(NotificationAuditInterceptor.name),
    'interceptor'
  )

  /**
   * @param options - The resolved, frozen module options (carries the tenant resolver + mask).
   * @param auditLog - The audit-log repository (no-op when none configured).
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    private readonly auditLog: INotificationLogRepository
  ) {}

  /**
   * Taps the handler stream: records `'sent'` after a successful dispatch and
   * `'failed'` before re-throwing a rejected one. The success recording runs
   * downstream of the error handler so a failure is audited exactly once.
   *
   * @param context - The execution context exposing the handler arguments + request.
   * @param next - The downstream call handler.
   * @returns The original stream, unchanged except for the audit side effect.
   */
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) =>
        from(
          this.recordMeta(
            context,
            'failed',
            maskAddressTokens(toErrorMessage(error), this.options.audit.maskRecipient)
          )
        ).pipe(concatMap(() => throwError(() => error)))
      ),
      concatMap((value) => {
        const failed = this.isFailedPush(context, value)
        return from(
          this.recordMeta(
            context,
            failed ? 'failed' : 'sent',
            failed ? 'push provider failed' : undefined
          )
        ).pipe(map(() => value))
      })
    )
  }

  /**
   * Whether a push dispatch returned and yet delivered to no token: every per-token result names a
   * failure (a `reason`, or the deprecated `error`), which is how the service itself audits it. The handler value is the dispatch result
   * (`{ channel, result: { results } }`) or a bare send result (`{ results }`).
   */
  private isFailedPush(context: ExecutionContext, value: unknown): boolean {
    try {
      if (this.extractDispatchInput(context)?.channel !== 'push') {
        return false
      }
      const inner: unknown = Reflect.get(Object(value), 'result') ?? value
      const results: unknown = Reflect.get(Object(inner), 'results')
      return (
        Array.isArray(results) &&
        results.length > 0 &&
        Array.from(results as unknown[]).every(
          (entry: unknown) =>
            typeof entry === 'object' &&
            entry !== null &&
            (Reflect.get(entry, 'reason') !== undefined ||
              Reflect.get(entry, 'error') !== undefined)
        )
      )
    } catch {
      // A hostile argument or result is the audit write's to report, inside its own boundary.
      return false
    }
  }

  /**
   * Builds and writes the audit entry for one intercepted dispatch. Does nothing
   * when no argument matches the dispatch shape. Swallows write failures unless
   * `audit.swallowErrors` is `false`.
   */
  private async recordMeta(
    context: ExecutionContext,
    verb: NotificationLogVerb,
    errorMessage?: string
  ): Promise<void> {
    try {
      const input = this.extractDispatchInput(context)
      if (input === null) {
        return
      }
      const tenantId = await this.resolveTenantId(context, input.tenantId)
      await this.auditLog.create(this.buildEntry(input, tenantId, verb, errorMessage))
    } catch (error) {
      if (!this.options.audit.swallowErrors) {
        // The underlying error rides only on `Error.cause` — `details` is serialized
        // into the HTTP response body, so internal error text must never land there.
        throw new NotificationException('AUDIT_LOG_FAILED', undefined, { cause: error })
      }
      this.auditWarning.warn(error)
    }
  }

  /** Returns the first handler argument shaped like a {@link DispatchInput}, else `null`. */
  private extractDispatchInput(context: ExecutionContext): DispatchInput | null {
    for (const arg of context.getArgs<unknown[]>()) {
      if (this.isDispatchInput(arg)) {
        return arg
      }
    }
    return null
  }

  /** Narrows an unknown argument to a {@link DispatchInput} by structural shape. */
  private isDispatchInput(value: unknown): value is DispatchInput {
    if (typeof value !== 'object' || value === null) {
      return false
    }
    const candidate = value as Record<string, unknown>
    if (
      candidate.channel !== 'email' &&
      candidate.channel !== 'otp' &&
      candidate.channel !== 'push'
    ) {
      return false
    }
    if (typeof candidate.tenantId !== 'string') {
      return false
    }
    return typeof candidate.payload === 'object' && candidate.payload !== null
  }

  /**
   * Resolves the trusted tenant id from `tenantIdResolver(request)`.
   *
   * Falls back to the payload-supplied value only when no resolver is configured or
   * the context has no first argument — the payload reaches the handler from the caller, so
   * that value is asserted rather than authenticated, and an entry built from it
   * attributes the event to whichever tenant the caller named.
   *
   * A value that identifies nobody is refused rather than recorded, on BOTH paths:
   * the resolver's answer and the payload fallback. The fallback is the default path
   * — most consumers configure no resolver — so guarding only the resolver would
   * leave the common case unchecked, which is where a blank tenant actually arrives.
   *
   * @throws Error When either the resolved or the fallback tenant id is not a
   *   string, or is blank.
   */
  private async resolveTenantId(context: ExecutionContext, fallback: string): Promise<string> {
    const resolver = this.options.global.tenantIdResolver
    if (resolver === undefined) {
      assertIdentifies(INTERCEPTOR_NAME, 'the payload tenant id', fallback)
      return fallback
    }
    const request = this.extractRequest(context)
    if (request === null) {
      assertIdentifies(INTERCEPTOR_NAME, 'the payload tenant id', fallback)
      return fallback
    }
    const resolved = await resolver(request)
    assertIdentifies(INTERCEPTOR_NAME, 'the resolved tenant id', resolved)
    return resolved
  }

  /** Reads the first context argument as the request, `null` when it is absent. */
  private extractRequest(context: ExecutionContext): NotificationRequest | null {
    try {
      return context.switchToHttp().getRequest<NotificationRequest | undefined>() ?? null
    } catch {
      return null
    }
  }

  /** Assembles the audit entry — masked recipient, never the dispatched payload. */
  private buildEntry(
    input: DispatchInput,
    tenantId: string,
    verb: NotificationLogVerb,
    errorMessage: string | undefined
  ): NotificationLogEntry {
    const purpose = this.extractPurpose(input)
    return {
      timestamp: Date.now(),
      tenantId,
      channel: input.channel,
      verb,
      recipient: this.options.audit.maskRecipient(this.extractRecipient(input)),
      providerName: INTERCEPTOR_PROVIDER_NAME,
      metadata: { interceptedBy: 'NotificationAuditInterceptor' },
      ...(purpose !== undefined ? { purpose } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {})
    }
  }

  /** Extracts the (unmasked) recipient from the dispatch payload. */
  private extractRecipient(input: DispatchInput): string {
    if (input.channel === 'email') {
      return Array.isArray(input.payload.to) ? (input.payload.to[0] ?? '') : input.payload.to
    }
    if (input.channel === 'push') {
      // A device token is a credential for one install: the entry holds a count, never a token.
      const tokens: unknown = input.payload.tokens
      return `devices:${String(Array.isArray(tokens) ? tokens.length : 1)}`
    }
    return input.payload.recipient
  }

  /**
   * Extracts the audit `purpose`: the OTP purpose, or the email template name. The interceptor sees
   * the payload before the service refuses it and audits a refused call too, so an OTP purpose that
   * is not a plain name is left out of the entry: a control character in it would forge a log
   * record and its length is unbounded.
   */
  private extractPurpose(input: DispatchInput): string | undefined {
    if (input.channel === 'push') {
      return undefined
    }
    if (input.channel !== 'otp') {
      return input.payload.template
    }
    return purposeProblem(input.payload.purpose) === undefined ? input.payload.purpose : undefined
  }
}

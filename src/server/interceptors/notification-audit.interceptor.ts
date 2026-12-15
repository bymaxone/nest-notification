/**
 * @fileoverview Opt-in audit interceptor for dispatch-shaped handler arguments.
 * @layer infrastructure
 *
 * Records one audit entry per intercepted dispatch — `verb: 'sent'` on success (`'skipped'` for a
 * send a preference refused),
 * `verb: 'failed'` (with the error message) on rejection, then re-throws.
 *
 * Under HTTP the dispatch is the parsed request body; elsewhere (microservice, gateway,
 * GraphQL) it is the first handler argument shaped like one. The `tenantId` it names comes
 * from the caller, so it is never the tenant of the entry. That is
 * `global.tenantIdResolver(request)`, which only an HTTP call has a request for. Without an
 * answer from it the entry's `tenantId` is `''` and the caller's value is kept as
 * `metadata.claimedTenantId`, left out when it cannot identify a tenant or is too long. The
 * write comes after the handler ran, so no call is checked. A value whose `tenantId` is not
 * a string is not recognised as a dispatch and is skipped.
 *
 * The entry NEVER carries the dispatched payload (an OTP `verify` payload holds a
 * guessed code) — only the channel, the masked recipient, the purpose/template,
 * and a fixed `providerName: '__interceptor__'` marker. Audit failures are
 * swallowed by default (`audit.swallowErrors`) so auditing can never crash the
 * request flow; a consumer that sets `swallowErrors: false` opts into propagation.
 *
 * NOT auto-registered: a consumer opts in explicitly, on the handlers that dispatch. Wired
 * globally it records every call of the dispatch shape, whatever the handler did with it.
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
import { assertIdentifies, isWellFormed, purposeProblem } from '../utils/tenant-scope'

/** Prefix quoted in guard failures raised by this interceptor. */
const INTERCEPTOR_NAME = 'NotificationAuditInterceptor'

/** The value when it is text: an HTTP body reaches the interceptor before any pipe. */
const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

/** Marker `providerName` distinguishing interceptor-level entries from service-level ones. */
const INTERCEPTOR_PROVIDER_NAME = '__interceptor__'

/** The longest claimed tenant id an entry carries, so a caller cannot size the write. */
const MAX_CLAIMED_TENANT_ID_LENGTH = 128

/** The metadata for a tenant the caller named and nothing vouched for. */
function claimOf(tenantId: string): { claimedTenantId?: string } {
  const plain =
    tenantId.length <= MAX_CLAIMED_TENANT_ID_LENGTH &&
    tenantId.trim() !== '' &&
    !/\p{Cc}/u.test(tenantId) &&
    isWellFormed(tenantId)
  return plain ? { claimedTenantId: tenantId } : {}
}

/** Coerces an unknown thrown value into a safe, message-only string. */
function toErrorMessage(error: unknown): string {
  return describeError(error)
}

/**
 * Whether the handler's value is that of a send a preference refused: the dispatch result, with the
 * mark on itself (email) or on `result` (push), or a send result alone. A value that cannot be read
 * is the audit write's to report.
 */
function isSkippedSend(value: unknown): boolean {
  try {
    const whole = Object(value) as object
    const inner = Object(Reflect.get(whole, 'result') ?? whole) as object
    return [whole, inner].some(
      (each) => Object.hasOwn(each, 'isSkipped') && Reflect.get(each, 'isSkipped') === true
    )
  } catch {
    return false
  }
}

/**
 * Records an audit entry for a call whose HTTP request body, or whose handler argument
 * outside HTTP, is a dispatch object.
 *
 * @example
 * ```ts
 * @UseInterceptors(NotificationAuditInterceptor)
 * @Post('notify')
 * notify(@Body() body: NotifyBody) {
 *   // `NotifyBody` declares `channel`, `tenantId` and `payload`. Pass on only what a caller may set.
 *   return this.notifications.dispatch({
 *     channel: 'email',
 *     tenantId: this.tenantOfTheCaller(),
 *     payload: { to: body.payload.to, template: 'welcome' },
 *   })
 * }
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
        const succeeded = isSkippedSend(value) ? 'skipped' : 'sent'
        return from(
          this.recordMeta(
            context,
            failed ? 'failed' : succeeded,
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
   * when the call carries no dispatch object. Swallows write failures unless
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
      const tenantId = await this.resolveTenantId(context)
      const message = this.withoutSubmittedCode(input, errorMessage)
      await this.auditLog.create(this.buildEntry(input, tenantId, verb, message))
    } catch (error) {
      if (!this.options.audit.swallowErrors) {
        // The underlying error rides only on `Error.cause` — `details` is serialized
        // into the HTTP response body, so internal error text must never land there.
        throw new NotificationException('AUDIT_LOG_FAILED', undefined, { cause: error })
      }
      this.auditWarning.warn(error)
    }
  }

  /**
   * Returns the dispatch of the call, else `null`: under HTTP the parsed request body, which
   * Nest does not pass among the handler context's arguments, and elsewhere the first of
   * those arguments shaped like a {@link DispatchInput}.
   */
  private extractDispatchInput(context: ExecutionContext): DispatchInput | null {
    const candidates: unknown[] =
      context.getType() === 'http'
        ? [context.switchToHttp().getRequest<{ body?: unknown }>().body]
        : context.getArgs()
    return candidates.find((value): value is DispatchInput => this.isDispatchInput(value)) ?? null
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
   * `tenantIdResolver(request)` for an HTTP call, else `undefined`: there is no request to
   * hand it, and nothing else vouches for a tenant.
   *
   * @throws NotificationException When the resolver's answer cannot identify a tenant.
   */
  private async resolveTenantId(context: ExecutionContext): Promise<string | undefined> {
    const resolver = this.options.global.tenantIdResolver
    if (resolver === undefined || context.getType() !== 'http') {
      return undefined
    }
    const resolved = await resolver(context.switchToHttp().getRequest<NotificationRequest>())
    assertIdentifies(INTERCEPTOR_NAME, 'the resolved tenant id', resolved)
    return resolved
  }

  /**
   * Keeps a submitted OTP code out of the entry when a handler's error repeats it. The body is
   * unvalidated, and a code that is not text has no rendering to search for, so then the whole
   * message is withheld.
   */
  private withoutSubmittedCode(input: DispatchInput, message?: string): string | undefined {
    const code: unknown = Reflect.get(input.payload, 'code')
    if (code === undefined || code === null) {
      return message
    }
    if (typeof code !== 'string') {
      return message === undefined ? undefined : '[message withheld]'
    }
    const text = code.trim()
    return text === '' ? message : message?.replaceAll(text, '[code]')
  }

  /** Assembles the audit entry — masked recipient, never the dispatched payload. */
  private buildEntry(
    input: DispatchInput,
    tenantId: string | undefined,
    verb: NotificationLogVerb,
    errorMessage: string | undefined
  ): NotificationLogEntry {
    const purpose = this.extractPurpose(input)
    return {
      timestamp: Date.now(),
      tenantId: tenantId ?? '',
      channel: input.channel,
      verb,
      recipient: this.options.audit.maskRecipient(this.extractRecipient(input)),
      providerName: INTERCEPTOR_PROVIDER_NAME,
      metadata: {
        interceptedBy: 'NotificationAuditInterceptor',
        ...(tenantId === undefined ? claimOf(input.tenantId) : {})
      },
      ...(purpose !== undefined ? { purpose } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {})
    }
  }

  /**
   * Extracts the (unmasked) recipient from the dispatch payload. The payload is not validated
   * yet, so a value that is not a string is recorded as empty.
   */
  private extractRecipient(input: DispatchInput): string {
    if (input.channel === 'email') {
      const to: unknown = input.payload.to
      return textOf(Array.isArray(to) ? to[0] : to) ?? ''
    }
    if (input.channel === 'push') {
      // A device token is a credential for one install: the entry holds a count, never a token.
      const tokens: unknown = input.payload.tokens
      return `devices:${String(Array.isArray(tokens) ? tokens.length : 1)}`
    }
    return textOf(input.payload.recipient) ?? ''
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
      return textOf(input.payload.template)
    }
    return purposeProblem(input.payload.purpose) === undefined ? input.payload.purpose : undefined
  }
}

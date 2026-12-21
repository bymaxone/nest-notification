/**
 * @fileoverview Push notification service.
 * @layer application
 *
 * Sends one message to many device tokens through the configured {@link IPushProvider} and answers
 * per token. `send` stores no token: the host keeps them and acts on the closed
 * `PushFailureReason` of each result (`token_unregistered` means delete it).
 *
 * What is audited and what is not: one entry per send, naming the tenant, the provider and counts.
 * A device token, the title, the body and the data payload are never written to it, and a provider's
 * own error text is neither audited nor attached to the error a caller receives.
 */

import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common'

import { NOTIFICATION_ERROR_CODES } from '../../shared/constants/error-codes'
import type { PushFailureReason, PushReceiptResult } from '../../shared/types/push.types'
import {
  BYMAX_NOTIFICATION_AUDIT_SINK,
  BYMAX_NOTIFICATION_OBSERVER,
  BYMAX_NOTIFICATION_OPTIONS,
  BYMAX_NOTIFICATION_PUSH_DEVICE_STORE,
  BYMAX_NOTIFICATION_PUSH_PROVIDER
} from '../bymax-notification.constants'
import type { ResolvedNotificationOptions } from '../config/resolved-options'
import { NotificationException } from '../errors/notification-exception'
import type {
  INotificationLogRepository,
  NotificationLogEntry
} from '../interfaces/notification-log-repository.interface'
import type {
  INotificationObserver,
  NotificationSendOutcome
} from '../interfaces/notification-observer.interface'
import type { NotificationPreferenceRef } from '../interfaces/notification-preferences.interface'
import type { IPushDeviceStore } from '../interfaces/push-device-store.interface'
import type {
  PushDeviceScope,
  PushSendToUserInput,
  PushSendToUserResult
} from '../interfaces/push-device.interface'
import type {
  IPushProvider,
  PushSendOptions,
  PushSendResult
} from '../interfaces/push-provider.interface'
import { NotificationPreferencesService } from '../preferences/notification-preferences.service'
import { refusalOf } from '../preferences/preference-gate'
import { PushDeviceAudit } from '../push/push-device-audit'
import { storeNameOf } from '../push/push-store-ask'
import { PushUserDevices } from '../push/push-user-devices'
import { readCategory } from '../push/push-user-input'
import { accepted, auditAfterAcceptance, isAccepted } from '../utils/accepted-answer'
import { writeAudit } from '../utils/audit-write'
import { AuditWriteWarning } from '../utils/audit-write-warning'
import { isUnavailableProviderError } from '../utils/availability'
import { copyByName, refuseInput } from '../utils/bounded-list'
import { startTimer } from '../utils/elapsed'
import { readHostName } from '../utils/host-name'
import { isLibraryError } from '../utils/is-library-error'
import { reportPushFailures, reportSend, runInSpan } from '../utils/observe'
import { rethrowRefusal } from '../utils/provider-refusal'
import {
  closedReason,
  failsTheSend,
  logPushFailure,
  reasonOfError
} from '../utils/push-failure-log'
import { PUSH_KEYS, isUsableToken, readIdList, readPush } from '../utils/push-send-input'
import { readName } from '../utils/read-options'
import { assertStandardRealmRoot, checkedAwait, own, ownChecked } from '../utils/realm-root'
import { assertAuditUserId, scopeIdentifier } from '../utils/scope-identifier'
import { assertIdentifies } from '../utils/tenant-scope'

const OWNER = 'PushService'
const NANOSECONDS_PER_SECOND = 1_000_000_000

/** A push to send. `tokens` is one device token or a list; the rest is the message. */
export interface PushSendInput extends PushSendOptions {
  /** Send only if this user's preferences allow this event. */
  preference?: NotificationPreferenceRef
  /** Tenant the send belongs to. */
  tenantId: string
  /** Associated user id, recorded in the audit entry. */
  userId?: string
}

/** Who a send is for and how many tokens it carries; nothing a token or a message holds. */
interface SendScope {
  tenantId: string
  userId: string | undefined
  tokenCount: number
  /** The category of a send to a user, recorded as the entry's `purpose`. */
  purpose?: string | undefined
}

/** How far a send got, which decides how the observer counts it. */
interface SendProgress {
  stage: 'before-provider' | 'skipped' | 'accepted' | 'failed'
  /** How many tokens failed for each reason, set once the send's answer is known. */
  reasons?: Partial<Record<PushFailureReason, number>>
}

/** The 503 mapping the other channels apply: a provider that could not be reached is retryable later. */
function unavailableStatus(error: unknown): { status?: HttpStatus } {
  return isUnavailableProviderError(error) ? { status: HttpStatus.SERVICE_UNAVAILABLE } : {}
}

/** How a send ended, decided by how far it got and not by the error it ended in. */
function outcomeOf(progress: SendProgress, error: unknown): NotificationSendOutcome {
  if (progress.stage === 'skipped') {
    return 'skipped'
  }
  if (progress.stage === 'accepted') {
    return 'sent'
  }
  if (progress.stage === 'failed') {
    return 'failed'
  }
  return isLibraryError(error) ? 'rejected' : 'failed'
}

/** What a send to a user answers when it sent nothing. */
function noDevices(isSkipped: boolean): PushSendToUserResult {
  return {
    devices: 0,
    accepted: 0,
    removed: 0,
    failures: {},
    ...(isSkipped ? { isSkipped: true } : {})
  }
}

/** The tenant and user a send names, judged before anything else is read from it. */
function readEnvelope(raw: PushSendInput): { tenantId: string; userId: string | undefined } {
  if (typeof raw !== 'object' || raw === null) {
    throw refuseInput(OWNER, 'input', 'must be an object')
  }
  const { tenantId, userId } = raw
  assertIdentifies(OWNER, 'tenantId', tenantId)
  assertAuditUserId(OWNER, userId)
  return { tenantId, userId }
}

/** What a send to a user reads from its input, judged before anything is read from the registry. */
function readUserSend(raw: PushSendToUserInput): {
  scope: PushDeviceScope
  purpose: string | undefined
  message: Omit<PushSendOptions, 'tokens'>
  preference: unknown
} {
  if (typeof raw !== 'object' || raw === null) {
    throw refuseInput(OWNER, 'input', 'must be an object')
  }
  const { tenantId, userId, category, preference } = copyByName(raw, [
    'tenantId',
    'userId',
    'category',
    'preference'
  ]) as Record<string, unknown>
  scopeIdentifier(OWNER, 'tenantId', tenantId)
  scopeIdentifier(OWNER, 'userId', userId)
  const purpose = readCategory(OWNER, category)
  // The message is judged before anything is read, so a user with no device still refuses a bad one.
  // The user id stands in for the token the message checks need: no device has been read yet.
  const { message } = readPush(OWNER, {
    ...copyByName(raw, PUSH_KEYS),
    tokens: [userId as string]
  } as PushSendOptions)
  const scope = { tenantId: tenantId as string, userId: userId as string }
  return { scope, purpose, message, preference }
}

/** How many tokens failed for each closed reason: counts only, no token and no provider text. */
function reasonsOf(
  failures: PushSendResult['results']
): Partial<Record<PushFailureReason, number>> {
  const counted = new Map<PushFailureReason, number>()
  for (const result of failures) {
    const reason = closedReason(Reflect.get(result, 'reason'))
    counted.set(reason, (counted.get(reason) ?? 0) + 1)
  }
  return Object.fromEntries(counted)
}

/** The tally of a send to a user: how many were accepted, and how many failed for each reason. */
function tallyOf(results: PushSendResult['results'], removed: number): PushSendToUserResult {
  const failures: Partial<Record<PushFailureReason, number>> = reasonsOf(results.filter(hasFailed))
  return {
    devices: results.length,
    accepted: results.filter((result) => !hasFailed(result)).length,
    removed,
    failures
  }
}

/** The result of a token that never reached the provider because it cannot be a token. */
function invalidToken(token: string): PushSendResult['results'][number] {
  return { token, reason: 'token_invalid', retryable: false }
}

/** Whether a result is a failure: it names a `reason`, or the host's provider reported an `error`. */
function hasFailed(result: PushSendResult['results'][number]): boolean {
  return result.reason !== undefined || Reflect.get(result, 'error') !== undefined
}

/** Whether every token of a send failed: the one reading the audit verb and the observer outcome share. */
function allFailed(results: PushSendResult['results']): boolean {
  return results.every(hasFailed)
}

/**
 * Whether a provider's answer is one result per token, in the order the tokens were given, each an
 * object naming its own token: the only shape the service can match to tokens and count.
 */
function isAnswerFor(answer: unknown, tokens: readonly string[]): answer is PushSendResult {
  const results: unknown = (answer as { results?: unknown } | null | undefined)?.results
  if (!Array.isArray(results) || results.length !== tokens.length) {
    return false
  }
  // By index, so a hole in a sparse list is read as the `undefined` it is and refused, not skipped.
  for (let index = 0; index < tokens.length; index += 1) {
    const result: unknown = results.at(index)
    if (typeof result !== 'object' || result === null) {
      return false
    }
    if (Reflect.get(result, 'token') !== tokens.at(index)) {
      return false
    }
  }
  return true
}

/** One result per token, in order: a token that was never sent is answered as invalid. */
function answerOf(tokens: readonly string[], delivered: readonly unknown[]): PushSendResult {
  let next = 0
  return {
    results: tokens.map((token) => {
      if (!isUsableToken(token)) {
        return invalidToken(token)
      }
      const result = delivered.at(next)
      next += 1
      return result as PushSendResult['results'][number]
    })
  }
}

/** What this process has seen of the provider's credentials: instants only, never a token or an endpoint. */
export interface PushCredentialObservation {
  /** Epoch ms of the last send in which at least one token was accepted; `null` before any. */
  readonly lastAcceptedAt: number | null
  /** Epoch ms of the last send in which a token failed with reason `credentials`; `null` before any. */
  readonly lastRefusedAt: number | null
}

/** Push notification service. */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name)

  private userDevicesOf?: PushUserDevices

  private lastAcceptedAt: number | null = null

  private lastRefusedAt: number | null = null

  /** @internal */
  private readonly auditWarning = new AuditWriteWarning(this.logger, 'push')

  /**
   * @param options - The resolved, frozen module options.
   * @param provider - The configured push provider.
   * @param auditLog - The audit-log repository (no-op when none configured).
   * @param observer - The optional metrics/tracing observer.
   * @param preferences - Asked about a send that carries `preference`.
   * @param deviceStore - The device registry's store; absent without `push.devices`.
   */
  constructor(
    @Inject(BYMAX_NOTIFICATION_OPTIONS)
    private readonly options: ResolvedNotificationOptions,
    @Inject(BYMAX_NOTIFICATION_PUSH_PROVIDER)
    private readonly provider: IPushProvider,
    @Inject(BYMAX_NOTIFICATION_AUDIT_SINK)
    private readonly auditLog: INotificationLogRepository,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_OBSERVER)
    private readonly observer?: INotificationObserver,
    @Optional()
    @Inject(NotificationPreferencesService)
    private readonly preferences?: NotificationPreferencesService,
    @Optional()
    @Inject(BYMAX_NOTIFICATION_PUSH_DEVICE_STORE)
    private readonly deviceStore?: IPushDeviceStore | null
  ) {}

  /**
   * Whether the push channel is configured and its provider is ready.
   *
   * @returns `true` when both hold.
   * @throws NotificationException `PUSH_PROVIDER_NOT_CONFIGURED` when the provider's answer is not a boolean.
   */
  isConfigured(): boolean {
    if (!this.options.push) {
      return false
    }
    try {
      const answer: unknown = this.provider.isConfigured()
      if (typeof answer !== 'boolean') {
        throw new NotificationException('PUSH_PROVIDER_NOT_CONFIGURED')
      }
      return answer
    } catch (error) {
      throw new NotificationException('PUSH_PROVIDER_NOT_CONFIGURED', undefined, { cause: error })
    }
  }

  /**
   * What this process has seen of the provider's credentials since it started: when a send last had
   * a token accepted, and when one last failed with reason `credentials`. It is read from memory, makes
   * no call to the provider and carries no token, endpoint or device id.
   *
   * @returns The two instants in epoch milliseconds, `null` for one not seen yet.
   */
  getCredentialObservation(): PushCredentialObservation {
    return { lastAcceptedAt: this.lastAcceptedAt, lastRefusedAt: this.lastRefusedAt }
  }

  /** Writes the warning for a provider answer and remembers what it showed of the credentials. */
  private noteAnswer(delivered: readonly unknown[]): void {
    this.warnAnswered(delivered)
    this.observeCredentials(
      delivered.map((result) => Reflect.get(Object(result), 'reason')),
      delivered.some((result) => !hasFailed(result as PushSendResult['results'][number]))
    )
  }

  /** Remembers the instants a send showed the credentials accepted or refused. */
  private observeCredentials(reasons: readonly unknown[], accepted: boolean): void {
    const now = Date.now()
    if (accepted) {
      this.lastAcceptedAt = now
    }
    if (reasons.includes('credentials')) {
      this.lastRefusedAt = now
    }
  }

  /**
   * Sends a push to one or more device tokens.
   *
   * @param input - The tokens and the message.
   * @returns One result per token, in the order the tokens were given. A token the provider could
   * not serve is a result with a `reason`, not a thrown error, so one bad token never fails its batch.
   * @throws NotificationException `INVALID_SCOPE_IDENTIFIER` (a malformed input), `PUSH_SEND_FAILED`
   * (nothing was sent; 503 when the provider was unreachable), or `AUDIT_LOG_FAILED`.
   * With `preference` and the `preferences` option, also `INVALID_QUERY` (an unknown event) and
   * `PREFERENCE_STORE_UNAVAILABLE`.
   */
  send(input: PushSendInput): Promise<PushSendResult> {
    return ownChecked(
      this.observed((progress) => this.sendUnobserved(input, progress)),
      OWNER
    )
  }

  /**
   * Sends a push to every device a user has registered, and removes the devices the provider
   * reports unregistered. Nothing it answers, logs or audits carries a device token.
   *
   * @param input - Whose devices, and the message.
   * @returns How many devices there were, how many the provider accepted, how many were removed
   * and how many failed, by reason. A user with no device answers zeros and no provider is called.
   * @throws NotificationException `PUSH_DEVICES_NOT_CONFIGURED` (checked first, before anything is
   * audited), `INVALID_SCOPE_IDENTIFIER`, `PUSH_DEVICE_STORE_UNAVAILABLE`, or what `send` throws.
   * With `preference` and the `preferences` option, also `INVALID_QUERY` and
   * `PREFERENCE_STORE_UNAVAILABLE`.
   */
  sendToUser(input: PushSendToUserInput): Promise<PushSendToUserResult> {
    return ownChecked(
      this.observed((progress) => this.sendToUserUnobserved(input, progress)),
      OWNER
    )
  }

  /**
   * Reads the delivery receipts of earlier sends, where the provider has any.
   *
   * @param ticketIds - The `messageId`s of earlier results. A receipt the provider has not produced
   * yet is `pending`.
   * @returns One result per id.
   * @throws NotificationException `CHANNEL_DISABLED` (the provider has no receipts) or `PUSH_SEND_FAILED`.
   */
  fetchReceipts(ticketIds: readonly string[]): Promise<PushReceiptResult[]> {
    return ownChecked(this.receipts(ticketIds), OWNER)
  }

  private async receipts(ticketIds: readonly string[]): Promise<PushReceiptResult[]> {
    const ids = readIdList(OWNER, 'ticketIds', ticketIds)
    const provider = this.provider
    if (typeof provider.fetchReceipts !== 'function') {
      throw new NotificationException('CHANNEL_DISABLED', {
        channel: 'push',
        reason: 'receipts_not_supported'
      })
    }
    try {
      const answer: unknown = await checkedAwait(provider.fetchReceipts(ids), OWNER)
      if (!Array.isArray(answer)) {
        throw new TypeError()
      }
      assertStandardRealmRoot(OWNER)
      return answer as PushReceiptResult[]
    } catch (error) {
      rethrowRefusal(error, OWNER)
      throw this.failure(error)
    }
  }

  /** Tells the observer how many tokens failed, by reason, when any did. */
  private reportFailures(progress: SendProgress): void {
    if (progress.reasons !== undefined && Object.keys(progress.reasons).length > 0) {
      reportPushFailures(this.observer, { reasons: progress.reasons })
    }
  }

  /** Runs one send inside the observer's span and tells it how the send ended. */
  private async observed<T>(run: (progress: SendProgress) => Promise<T>): Promise<T> {
    const progress: SendProgress = { stage: 'before-provider' }
    const started = process.hrtime.bigint()
    const seconds = (): number => Number(process.hrtime.bigint() - started) / NANOSECONDS_PER_SECOND
    let result: T
    try {
      result = await own(
        runInSpan(
          this.observer,
          'notification.send',
          { channel: 'push' },
          () => run(progress),
          OWNER
        ),
        OWNER
      )
    } catch (error) {
      reportSend(this.observer, {
        channel: 'push',
        outcome: outcomeOf(progress, error),
        seconds: seconds()
      })
      this.reportFailures(progress)
      throw error
    }
    reportSend(this.observer, {
      channel: 'push',
      // A send that returned is `sent` unless it got no further than a failure or a refusal.
      outcome: outcomeOf(progress, undefined),
      seconds: seconds()
    })
    this.reportFailures(progress)
    // An answer the provider gave is returned whatever the realm holds by now.
    if (isAccepted(result)) {
      return accepted(result as T & object)
    }
    assertStandardRealmRoot(OWNER)
    return result
  }

  private async sendToUserUnobserved(
    raw: PushSendToUserInput,
    progress: SendProgress
  ): Promise<PushSendToUserResult> {
    const devices = this.userDevices()
    const { scope, purpose, message, preference } = readUserSend(raw)
    if (preference !== undefined) {
      const ref =
        typeof preference === 'object' && preference !== null
          ? { userId: scope.userId, event: readName(preference, 'event') }
          : preference
      const refused = await own(
        this.skipped(ref, { ...scope, tokenCount: 0, purpose }, progress),
        OWNER
      )
      if (refused) {
        // Every host call is judged already: resolving the answer reads nothing a caller planted.
        return accepted(noDevices(true))
      }
    }
    const tokens = await own(devices.tokensOf(scope), OWNER)
    if (tokens.length === 0) {
      progress.stage = 'skipped'
      return accepted(noDevices(false))
    }
    const answer = await own(
      this.sendUnobserved({ ...message, tokens, ...scope }, progress, purpose),
      OWNER
    )
    const unregistered = answer.results
      .filter((result) => Reflect.get(result, 'reason') === 'token_unregistered')
      .map((result) => result.token)
    const removed =
      unregistered.length === 0 ? 0 : await own(devices.prune(scope, unregistered), OWNER)
    // The provider has the messages: a refusal now would have the caller send them again.
    return accepted(tallyOf(answer.results, removed))
  }

  /** The registry reads and prunes of a send to a user. */
  private userDevices(): PushUserDevices {
    const devices = this.options.push?.devices
    const store = this.deviceStore
    if (!devices || !store) {
      throw new NotificationException('PUSH_DEVICES_NOT_CONFIGURED')
    }
    this.userDevicesOf ??= new PushUserDevices(
      devices,
      store,
      this.logger,
      new PushDeviceAudit(
        this.auditLog,
        this.logger,
        (userId) => this.options.audit.maskRecipient(userId),
        () => storeNameOf(store),
        OWNER
      ),
      OWNER
    )
    return this.userDevicesOf
  }

  private async sendUnobserved(
    raw: PushSendInput,
    progress: SendProgress,
    purpose?: string
  ): Promise<PushSendResult> {
    const push = this.requireOptions()
    // The envelope is read once: what is validated is what is sent and what is audited.
    const { tenantId, userId } = readEnvelope(raw)
    const read = readPush(OWNER, raw)
    const { preference } = copyByName(raw, ['preference'])
    if (preference !== undefined) {
      const scope = { tenantId, userId, tokenCount: read.tokens.length }
      const refused = await own(this.skipped(preference, scope, progress), OWNER)
      if (refused) {
        assertStandardRealmRoot(OWNER)
        return refused
      }
    }
    const ttlSeconds = read.message.ttlSeconds ?? push.defaultTtlSeconds
    // A token that cannot be one is answered here and never reaches the provider: it must not fail its batch.
    const usable = read.tokens.filter(isUsableToken)
    if (usable.length < read.tokens.length) {
      progress.reasons = { token_invalid: read.tokens.length - usable.length }
    }
    const send: PushSendOptions = {
      ...read.message,
      tokens: usable,
      ...(ttlSeconds === undefined ? {} : { ttlSeconds })
    }
    const scope: SendScope = { tenantId, userId, tokenCount: read.tokens.length, purpose }
    const elapsed = startTimer()
    const delivered: readonly unknown[] =
      usable.length === 0
        ? usable
        : (await own(this.deliver(send, scope, progress, elapsed), OWNER)).results
    const durationMs = usable.length === 0 ? undefined : elapsed()
    const answer = answerOf(read.tokens, delivered)
    progress.reasons = reasonsOf(answer.results.filter(hasFailed))
    progress.stage = allFailed(answer.results) ? 'failed' : 'accepted'
    this.noteAnswer(delivered)
    if (usable.length === 0) {
      await own(this.audit(this.auditEntry(scope, answer, durationMs)), OWNER)
      assertStandardRealmRoot(OWNER)
      return answer
    }
    const row = this.audit(this.auditEntry(scope, answer, durationMs))
    const warn = (error: unknown): void => this.auditWarning.warn(error)
    await own(auditAfterAcceptance(row, warn, OWNER), OWNER)
    return accepted(answer)
  }

  /**
   * Asks the user's preferences about a send that carries `preference`, and records one that is
   * refused.
   *
   * @returns The result of a refused send, or `undefined` when the send goes on.
   */
  private async skipped(
    preference: unknown,
    scope: SendScope,
    progress: SendProgress
  ): Promise<PushSendResult | undefined> {
    const refused: NotificationPreferenceRef | undefined = await own(
      refusalOf({
        service: this.preferences,
        options: this.options,
        logger: this.logger,
        preference,
        tenantId: scope.tenantId,
        channel: 'push',
        owner: OWNER
      }),
      OWNER
    )
    if (!refused) {
      return undefined
    }
    await own(
      this.audit({
        timestamp: Date.now(),
        tenantId: scope.tenantId,
        channel: 'push',
        verb: 'skipped',
        recipient: `devices:${String(scope.tokenCount)}`,
        providerName: this.providerName(),
        userId: refused.userId,
        metadata: { tokens: scope.tokenCount, event: refused.event },
        ...(scope.purpose === undefined ? {} : { purpose: scope.purpose })
      }),
      OWNER
    )
    // Only now: a refusal whose audit write rejects the send is `rejected`, not `skipped`.
    progress.stage = 'skipped'
    assertStandardRealmRoot(OWNER)
    return { results: [], isSkipped: true }
  }

  /** Hands the message to the provider; any failure it raises becomes `PUSH_SEND_FAILED`. */
  private async deliver(
    send: PushSendOptions,
    scope: SendScope,
    progress: SendProgress,
    elapsed: () => number
  ): Promise<PushSendResult> {
    try {
      const answer: unknown = await checkedAwait(this.provider.send(send), OWNER)
      if (!isAnswerFor(answer, [send.tokens].flat())) {
        throw new TypeError()
      }
      progress.stage = 'accepted'
      // A fresh object: returning the provider's own would read `then` off it.
      return accepted({ results: answer.results })
    } catch (error) {
      rethrowRefusal(error, OWNER)
      progress.stage = 'failed'
      const reason = reasonOfError(error)
      // A token refused before the send is already counted: the throw adds the ones it took down.
      const taken = [send.tokens].flat().length
      progress.reasons =
        reason === 'token_invalid'
          ? { token_invalid: (progress.reasons?.token_invalid ?? 0) + taken }
          : { ...progress.reasons, [reason]: taken }
      this.observeCredentials([reasonOfError(error)], false)
      this.warnThrown([send.tokens].flat().length, error)
      await own(this.auditFailure(scope, elapsed()), OWNER)
      throw this.failure(error)
    }
  }

  /** Writes the warning of a send that threw or whose answer could not be matched to the tokens: every token is counted as failed. */
  private warnThrown(sent: number, error: unknown): void {
    logPushFailure(this.logger, {
      provider: this.providerName(),
      reasons: [reasonOfError(error)],
      retryable: isUnavailableProviderError(error),
      tokens: sent,
      failed: sent,
      answered: false
    })
  }

  /**
   * Writes the warning of a send the provider answered when every token failed and not only for a
   * reason of its own: such an answer is a result, not a throw, so nothing else would name it. One
   * line for the send, never one per token.
   */
  private warnAnswered(results: readonly unknown[]): void {
    const failed = results.filter((result) =>
      hasFailed(result as PushSendResult['results'][number])
    )
    const reasons = failed.map((result) => Reflect.get(Object(result), 'reason'))
    if (!failsTheSend(reasons, results.length)) {
      return
    }
    logPushFailure(this.logger, {
      provider: this.providerName(),
      reasons,
      retryable: failed.every((result) => Reflect.get(Object(result), 'retryable') === true),
      tokens: results.length,
      failed: failed.length,
      answered: true
    })
  }

  /** Audits a failed provider call; the provider's own text appears nowhere in the entry. */
  private async auditFailure(scope: SendScope, durationMs: number): Promise<void> {
    await own(
      this.audit({
        timestamp: Date.now(),
        tenantId: scope.tenantId,
        channel: 'push',
        verb: 'failed',
        recipient: `devices:${String(scope.tokenCount)}`,
        providerName: this.providerName(),
        errorMessage: 'push provider failed',
        errorCode: NOTIFICATION_ERROR_CODES.PUSH_SEND_FAILED,
        durationMs,
        metadata: { tokens: scope.tokenCount },
        ...(scope.userId === undefined ? {} : { userId: scope.userId }),
        ...(scope.purpose === undefined ? {} : { purpose: scope.purpose })
      }),
      OWNER
    )
  }

  /** The error a caller receives for a failed provider call: classified, with no provider text or cause. */
  private failure(error: unknown): NotificationException {
    const status = unavailableStatus(error)
    // Nothing was sent (a send that may have been acted on returns results instead of throwing), so
    // `retryable` says only whether a retry can be expected to succeed: true for a 503, false for a 502.
    return new NotificationException(
      'PUSH_SEND_FAILED',
      { providerName: this.providerName(), retryable: status.status !== undefined },
      status
    )
  }

  private providerName(): string {
    return readHostName(() => this.provider.name)
  }

  private requireOptions(): NonNullable<ResolvedNotificationOptions['push']> {
    if (!this.options.push) {
      throw new NotificationException('CHANNEL_DISABLED', { channel: 'push' })
    }
    return this.options.push
  }

  /** The audit entry of a send the provider answered. */
  private auditEntry(
    scope: SendScope,
    answer: PushSendResult,
    durationMs: number | undefined
  ): NotificationLogEntry {
    const { tenantId, userId, tokenCount, purpose } = scope
    const failures = answer.results.filter(hasFailed)
    const failed = failures.length
    const isFailed = failed === tokenCount
    return {
      timestamp: Date.now(),
      tenantId,
      channel: 'push',
      verb: isFailed ? 'failed' : 'sent',
      ...(isFailed ? { errorCode: NOTIFICATION_ERROR_CODES.PUSH_SEND_FAILED } : {}),
      ...(durationMs === undefined ? {} : { durationMs }),
      recipient: `devices:${String(tokenCount)}`,
      providerName: this.providerName(),
      metadata: { tokens: tokenCount, failed },
      ...(failed === 0 ? {} : { pushReasons: reasonsOf(failures) }),
      ...(userId === undefined ? {} : { userId }),
      ...(purpose === undefined ? {} : { purpose })
    }
  }

  /** Writes an audit entry, swallowing failures unless `audit.swallowErrors` is `false`. */
  private audit(entry: NotificationLogEntry): Promise<void> {
    return ownChecked(
      writeAudit(
        () => this.auditLog.create(entry),
        this.options.audit.swallowErrors,
        (error) => {
          this.auditWarning.warn(error)
        },
        OWNER
      )
    )
  }
}

/**
 * @fileoverview The one send of the admin subpath: a template to the administrator's own address,
 * marked as a test, at most once per cooldown per administrator.
 * @layer admin
 */

import { HttpStatus } from '@nestjs/common'

import { NoOpNotificationLogRepository, NotificationException } from '@bymax-one/nest-notification'
import type {
  EmailSendPlatformTemplateInput,
  EmailService,
  INotificationLogRepository,
  NotificationErrorResponse
} from '@bymax-one/nest-notification'

import { assertSingleMailbox } from '../server/utils/recipient-list'
import { withDeadline } from './admin-deadline'
import type { Deadline } from './admin-deadline'
import type { ResolvedAdminOptions } from './admin-options'
import { renderData } from './admin-render-data'
import {
  assertActorUserId,
  assertKey,
  assertTenantId,
  checkVariables,
  invalidField,
  resolveLocale
} from './admin-validation'
import { TEST_SUBJECT_PREFIX } from './admin.constants'
import type {
  AdminSendTestInput,
  AdminSendTestPlatformInput,
  AdminSendTestResult
} from './admin.types'
import { testSendKey, testSendPlatformKey } from './test-send-throttle'
import type { ITestSendThrottle } from './test-send-throttle'

/** What a test send needs from the module. */
export interface SendTestSources {
  readonly options: ResolvedAdminOptions
  readonly email: EmailService | null
  readonly logRepository: INotificationLogRepository | null
  readonly defaultLocale: string
}

/** One test send after its checks; `tenantId` is `null` for a send of the platform itself. */
interface CheckedSend {
  readonly tenantId: string | null
  readonly actorUserId: string
  readonly to: string
  readonly key: string
  readonly locale: string
  readonly data: Record<string, unknown>
}

/** Reads each field once, then checks them in the order of the contract. */
function checkInput(raw: unknown, defaultLocale: string, isPlatform: boolean): CheckedSend {
  if (typeof raw !== 'object' || raw === null) {
    throw invalidField('input')
  }
  const tenantId = Reflect.get(raw, 'tenantId')
  const actorUserId = Reflect.get(raw, 'actorUserId')
  const to = Reflect.get(raw, 'to')
  const key = Reflect.get(raw, 'key')
  const locale = Reflect.get(raw, 'locale')
  const variables = Reflect.get(raw, 'variables')
  // The platform has no tenant: a `tenantId` the caller passes to its send is not read.
  const checkedTenant = isPlatform ? null : assertTenantId(tenantId)
  const checkedActor = assertActorUserId(actorUserId)
  if (typeof to !== 'string') {
    throw new NotificationException('EMAIL_INVALID_RECIPIENT', { reason: 'not_a_single_mailbox' })
  }
  const address = to.trim()
  assertSingleMailbox(address)
  return {
    tenantId: checkedTenant,
    actorUserId: checkedActor,
    to: address,
    key: assertKey('key', key),
    locale: resolveLocale(locale, defaultLocale),
    data: renderData(checkVariables(variables))
  }
}

/** Whether the audit repository can hold the entry of a send. */
function isAuditing(repository: INotificationLogRepository | null): boolean {
  return repository !== null && !(repository instanceof NoOpNotificationLogRepository)
}

/**
 * Gives the slot back; a failure here must not hide the refusal that caused it. It runs outside the
 * deadline: a send refused after the time ran out has left nothing, and its slot goes back too.
 */
async function giveBack(store: ITestSendThrottle, key: string, token: string): Promise<void> {
  try {
    await store.release(key, token)
  } catch {
    // The slot lapses with its ttl; the caller is told the refusal, not this.
  }
}

/**
 * How long a refused caller waits: what the store says the slot has left, or the whole cooldown
 * when it cannot say, answers outside the cooldown, or does not answer within `waitMs`, so a store
 * never makes the answer wrong or late. A late answer, or a late failure, is absorbed.
 */
async function secondsLeft(
  options: NonNullable<ResolvedAdminOptions['testSend']>,
  key: string,
  waitMs: number
): Promise<number> {
  const whole = options.cooldownSeconds
  const { store } = options
  if (waitMs < 1) {
    return whole
  }
  try {
    const left = await withDeadline(
      waitMs,
      async () => store.remainingSeconds?.(key),
      'test_send_throttle'
    )
    return typeof left === 'number' && Number.isInteger(left) && left >= 1
      ? Math.min(left, whole)
      : whole
  } catch {
    return whole
  }
}

/** Takes the slot of one administrator, or says how long to wait. */
async function takeSlot(
  options: NonNullable<ResolvedAdminOptions['testSend']>,
  key: string,
  deadline: Deadline
): Promise<string> {
  // Not a deadline step: a token granted after the time ran out must reach the caller, whose own
  // step then refuses it and gives the slot back.
  const holder = await options.store.tryAcquire(key, options.cooldownSeconds)
  if (holder === null) {
    // Half of what is left: the other half stays for answering the refusal, so a store that never
    // says how long is left is answered with the cooldown before the deadline answers for it.
    const waitMs = Math.floor(deadline.remainingMs() / 2)
    throw new NotificationException('TEST_SEND_COOLDOWN_ACTIVE', {
      retryAfterSeconds: await secondsLeft(options, key, waitMs)
    })
  }
  if (typeof holder !== 'string' || holder === '') {
    throw new NotificationException('STORE_UNAVAILABLE', {
      reason: 'invalid_answer',
      store: 'test_send_throttle'
    })
  }
  return holder
}

/** How far a test send got: whether the message was handed to the provider. */
interface Progress {
  isDispatching: boolean
}

/** What a send under a slot works on. */
interface SlotWork {
  readonly email: EmailService
  readonly store: ITestSendThrottle
  readonly key: string
  readonly send: CheckedSend
}

/**
 * A template the caller named that the renderer lacks is a missing resource (404), where the same
 * code raised for a template the host configured is the host's fault (500). The original error
 * stays on `cause`; any other error is returned as it came.
 */
function unknownTemplate(error: unknown): unknown {
  if (error instanceof NotificationException && error.code === 'notification.template_not_found') {
    return new NotificationException(
      'TEMPLATE_NOT_FOUND',
      (error.getResponse() as NotificationErrorResponse).error.details ?? undefined,
      { status: HttpStatus.NOT_FOUND, cause: error }
    )
  }
  return error
}

/** Takes the slot, sends, and gives the slot back when the failure came before the dispatch. */
async function sendUnderSlot(
  deadline: Deadline,
  work: SlotWork,
  progress: Progress,
  testSend: NonNullable<ResolvedAdminOptions['testSend']>
): Promise<AdminSendTestResult> {
  const { email, send } = work
  const token = await takeSlot(testSend, work.key, deadline)
  try {
    const envelope: EmailSendPlatformTemplateInput = {
      to: send.to,
      template: send.key,
      data: send.data,
      locale: send.locale,
      userId: send.actorUserId,
      subjectPrefix: TEST_SUBJECT_PREFIX,
      auditMetadata: { isTest: true },
      beforeDispatch: () => {
        deadline.assertOpen()
        progress.isDispatching = true
      }
    }
    const result = await deadline.step(
      () =>
        send.tenantId === null
          ? email.sendPlatformTemplate(envelope)
          : email.sendTemplate({ ...envelope, tenantId: send.tenantId }),
      'email_send'
    )
    return { messageId: result.messageId }
  } catch (caught) {
    const error = unknownTemplate(caught)
    // Nothing was handed to the provider, so no message left: the slot goes back. Once it was,
    // whatever the failure, the outcome is unknown and the slot stays held.
    if (!progress.isDispatching) {
      await giveBack(work.store, work.key, token)
    }
    throw error
  }
}

/**
 * Sends one template to one address as a test.
 * @param sources - The module's pieces.
 * @param raw - The caller's input; each field is read once.
 * @throws NotificationException `TEST_SEND_NOT_CONFIGURED`, `INVALID_QUERY`, `LIMIT_EXCEEDED`,
 *   `EMAIL_INVALID_RECIPIENT`, `TEST_SEND_COOLDOWN_ACTIVE`, `TEST_SEND_TIMED_OUT`, `STORE_UNAVAILABLE`, and whatever
 *   `EmailService.sendTemplate` throws.
 */
export function sendTest(
  sources: SendTestSources,
  raw: AdminSendTestInput
): Promise<AdminSendTestResult> {
  return runTest(sources, raw, false)
}

/**
 * Sends one template to one address as a test, as the platform itself: no tenant, the entry audited
 * with `tenantId: null`, and the administrator's slot in a key space of its own.
 * @param sources - The module's pieces.
 * @param raw - The caller's input; each field is read once.
 * @throws NotificationException the same as {@link sendTest}, and whatever
 *   `EmailService.sendPlatformTemplate` throws.
 */
export function sendTestPlatform(
  sources: SendTestSources,
  raw: AdminSendTestPlatformInput
): Promise<AdminSendTestResult> {
  return runTest(sources, raw, true)
}

/** The checks, the slot and the send that {@link sendTest} and {@link sendTestPlatform} share. */
async function runTest(
  sources: SendTestSources,
  raw: unknown,
  isPlatform: boolean
): Promise<AdminSendTestResult> {
  const { testSend } = sources.options
  if (testSend === null || !isAuditing(sources.logRepository)) {
    throw new NotificationException('TEST_SEND_NOT_CONFIGURED')
  }
  const email = sources.email
  if (email === null) {
    throw new NotificationException('EMAIL_PROVIDER_NOT_CONFIGURED')
  }
  const send = checkInput(raw, sources.defaultLocale, isPlatform)
  const slot =
    send.tenantId === null
      ? testSendPlatformKey(send.actorUserId)
      : testSendKey(send.tenantId, send.actorUserId)
  const progress: Progress = { isDispatching: false }
  try {
    return await withDeadline(
      sources.options.timeoutMs,
      (deadline) =>
        sendUnderSlot(
          deadline,
          { email, store: testSend.store, key: slot, send },
          progress,
          testSend
        ),
      'test_send_throttle'
    )
  } catch (error) {
    // The relay call was handed over and the time ran out: nothing says whether the mail left.
    if (
      progress.isDispatching &&
      error instanceof NotificationException &&
      error.code === 'notification.store_unavailable'
    ) {
      throw new NotificationException('TEST_SEND_TIMED_OUT')
    }
    throw error
  }
}

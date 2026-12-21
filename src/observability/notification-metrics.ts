/**
 * @fileoverview Publishes what the services report as Prometheus metrics, on the registry the
 * application's scrape endpoint serves: messages by channel, outcome and template, how long a send
 * took, what happens to codes by purpose, and why push tokens failed.
 * @layer observability
 *
 * Marked as a contributor, so `BymaxCoreModule` calls it once at bootstrap with the registry. Until
 * then, and in an application with metrics off, it records nothing. Every series that can exist is
 * created at zero when the metrics are registered, so a rate is defined from the first scrape, and a
 * label value outside the closed sets is dropped, so no caller can make the series grow.
 */

import { BymaxMetricsContributor } from '@bymax-one/nest-core/metrics'
import type { IMetricsContributor, MetricsRegistry } from '@bymax-one/nest-core/metrics'
import { Inject, Injectable, Optional } from '@nestjs/common'
import { Counter, Histogram } from '@prometheus-io/client'

import { BYMAX_NOTIFICATION_OPTIONS, NOTIFICATION_PURPOSES } from '@bymax-one/nest-notification'
import type {
  INotificationObserver,
  NotificationOtpEvent,
  NotificationPushFailureEvent,
  NotificationSendEvent
} from '@bymax-one/nest-notification'

import {
  NOTIFICATION_MAX_LABEL_VALUES,
  NOTIFICATION_METRIC_NAMES,
  NOTIFICATION_NO_TEMPLATE,
  NOTIFICATION_OTHER_LABEL,
  NOTIFICATION_OTP_EVENTS,
  NOTIFICATION_PUSH_FAILURE_REASONS,
  NOTIFICATION_SEND_CHANNELS,
  NOTIFICATION_SEND_OUTCOMES
} from './constants'
import { NOTIFICATION_TEMPLATE_KEYS } from './notification-metric-labels'

/** What the zero-initialisation needs of a counter. */
interface Zeroable {
  inc(labels: Record<string, string>, value: number): void
}

/** Every combination of the label values in `sets`, one labels object each. */
function combinations(sets: Readonly<Record<string, readonly string[]>>): Record<string, string>[] {
  return Object.entries(sets).reduce<Record<string, string>[]>(
    (all, [name, values]) =>
      all.flatMap((labels) => values.map((value) => ({ ...labels, [name]: value }))),
    [{}]
  )
}

/** Whether `value` is one of the closed `values`. */
function isOneOf<T extends string>(values: readonly T[], value: string): value is T {
  return (values as readonly string[]).includes(value)
}

/** The part of the module options the metrics read: the purposes the host configured. */
export interface NotificationMetricsOptions {
  readonly otp?: { readonly perPurpose?: Readonly<Record<string, unknown>> }
}

/** Whether the set holds the value; anything that is not one of its strings is not held. */
function holds(set: ReadonlySet<unknown>, value: unknown): boolean {
  return set.has(value)
}

/**
 * Counts sends and codes, and times sends, as metrics.
 *
 * Provide it, and hand it to the services as their observer with
 * `NotificationObservabilityModule`, which does both.
 */
@BymaxMetricsContributor()
@Injectable()
export class NotificationMetrics implements IMetricsContributor, INotificationObserver {
  #messages: Counter<'channel' | 'outcome' | 'template'> | undefined
  #duration: Histogram<'channel' | 'template'> | undefined
  #otp: Counter<'event' | 'purpose'> | undefined
  #pushFailures: Counter<'reason'> | undefined
  readonly #templates: ReadonlySet<string>
  readonly #purposes: ReadonlySet<string>

  /**
   * @param templates - The template keys that are label values; a template outside them is counted
   * as `other`. Without it no template is registered.
   * @param options - The resolved module options: the canonical purposes and the keys of
   * `otp.perPurpose` are the purposes that are label values, and any other is counted as `other`.
   */
  constructor(
    @Optional()
    @Inject(NOTIFICATION_TEMPLATE_KEYS)
    templates?: readonly string[],
    @Optional() @Inject(BYMAX_NOTIFICATION_OPTIONS) options?: NotificationMetricsOptions
  ) {
    this.#templates = new Set(templates)
    this.#purposes = new Set(
      [
        ...new Set([
          ...Object.values(NOTIFICATION_PURPOSES),
          ...Object.keys(options?.otp?.perPurpose ?? {})
        ])
      ].slice(0, NOTIFICATION_MAX_LABEL_VALUES)
    )
  }

  /**
   * Registers the collectors against the scrape registry, every series at zero.
   *
   * @param registry - The registry the scrape endpoint serves.
   */
  registerMetrics(registry: MetricsRegistry): void {
    this.#messages = new Counter({
      name: NOTIFICATION_METRIC_NAMES.messages,
      help: 'Messages the library was asked to send, by channel, how the send ended and the template key.',
      labelNames: ['channel', 'outcome', 'template'],
      registers: [registry]
    })
    this.#duration = new Histogram({
      name: NOTIFICATION_METRIC_NAMES.sendDuration,
      help: 'Seconds a send took, by channel and template key, from the call to its end.',
      labelNames: ['channel', 'template'],
      registers: [registry]
    })
    this.#otp = new Counter({
      name: NOTIFICATION_METRIC_NAMES.otp,
      help: 'What happened to one-time codes, by purpose: issued, verified, refused or locked out.',
      labelNames: ['event', 'purpose'],
      registers: [registry]
    })
    this.#pushFailures = new Counter({
      name: NOTIFICATION_METRIC_NAMES.pushFailures,
      help: 'Push tokens that failed, by the reason the failure belongs to.',
      labelNames: ['reason'],
      registers: [registry]
    })
    this.#zeroSeries()
  }

  /** Creates every series that can exist at zero, so a rate is defined from the first scrape. */
  #zeroSeries(): void {
    const template = [NOTIFICATION_NO_TEMPLATE, ...this.#templates, NOTIFICATION_OTHER_LABEL]
    const channel = NOTIFICATION_SEND_CHANNELS
    const duration = { inc: (labels: Record<string, string>): void => this.#duration?.zero(labels) }
    const series: [Zeroable | undefined, Record<string, readonly string[]>][] = [
      [this.#messages, { channel, outcome: NOTIFICATION_SEND_OUTCOMES, template }],
      [duration, { channel, template }],
      [
        this.#otp,
        { event: NOTIFICATION_OTP_EVENTS, purpose: [...this.#purposes, NOTIFICATION_OTHER_LABEL] }
      ],
      [this.#pushFailures, { reason: NOTIFICATION_PUSH_FAILURE_REASONS }]
    ]
    for (const [collector, sets] of series) {
      for (const labels of combinations(sets)) {
        // Only email names a template: every other channel has the one `none` series.
        if (
          labels.template === undefined ||
          labels.channel === 'email' ||
          labels.template === NOTIFICATION_NO_TEMPLATE
        ) {
          collector?.inc(labels, 0)
        }
      }
    }
  }

  /**
   * Counts a send that ended and records how long it took.
   *
   * @param event - The channel, the outcome, the duration in seconds and the template key, if any.
   */
  onSend(event: NotificationSendEvent): void {
    if (
      !isOneOf(NOTIFICATION_SEND_CHANNELS, event.channel) ||
      !isOneOf(NOTIFICATION_SEND_OUTCOMES, event.outcome)
    ) {
      return
    }
    const template = this.#templateLabel(event)
    this.#messages?.inc({ channel: event.channel, outcome: event.outcome, template })
    this.#duration?.observe({ channel: event.channel, template }, event.seconds)
  }

  /** A registered template key for an email, `none` for a send that names none, else `other`. */
  #templateLabel(event: NotificationSendEvent): string {
    if (event.channel !== 'email' || event.template === undefined) {
      return NOTIFICATION_NO_TEMPLATE
    }
    return holds(this.#templates, event.template) ? event.template : NOTIFICATION_OTHER_LABEL
  }

  /**
   * Counts something that happened to a code.
   *
   * @param event - What happened, and the purpose it happened to.
   */
  onOtp(event: NotificationOtpEvent): void {
    if (isOneOf(NOTIFICATION_OTP_EVENTS, event.event)) {
      const purpose = holds(this.#purposes, event.purpose)
        ? event.purpose
        : NOTIFICATION_OTHER_LABEL
      this.#otp?.inc({ event: event.event, purpose })
    }
  }

  /**
   * Counts the push tokens that failed, by reason; a reason outside the closed set is dropped.
   *
   * @param event - The number of failed tokens for each reason.
   */
  onPushFailures(event: NotificationPushFailureEvent): void {
    for (const [reason, count] of Object.entries(event.reasons)) {
      if (
        isOneOf(NOTIFICATION_PUSH_FAILURE_REASONS, reason) &&
        typeof count === 'number' &&
        Number.isSafeInteger(count) &&
        count > 0
      ) {
        this.#pushFailures?.inc({ reason }, count)
      }
    }
  }
}

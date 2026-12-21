/**
 * @fileoverview Holds the `template`, `purpose` and `reason` labels to the issue's acceptance: each
 * is proven by recording an event and reading the registry, a value the host did not register
 * collapses to the fixed fallback, and no caller-supplied text ever becomes a label.
 * @layer observability
 */

import { Counter, Registry } from '@prometheus-io/client'

import { NOTIFICATION_METRIC_NAMES, NOTIFICATION_PUSH_FAILURE_REASONS } from './constants'
import { NotificationMetrics, type NotificationMetricsOptions } from './notification-metrics'

const TEMPLATES = ['welcome', 'password_reset']

const OPTIONS = {
  otp: { perPurpose: { password_reset: {}, tenant_login: {} } }
}

function setup(
  templates: readonly string[] = TEMPLATES,
  options: NotificationMetricsOptions | undefined = OPTIONS
): { metrics: NotificationMetrics; registry: Registry } {
  const registry = new Registry()
  const metrics = new NotificationMetrics(templates, options)
  metrics.registerMetrics(registry)
  return { metrics, registry }
}

async function lines(registry: Registry): Promise<string[]> {
  return (await registry.metrics()).split('\n').filter((l) => l !== '' && !l.startsWith('#'))
}

async function valueOf(registry: Registry, series: string): Promise<number | undefined> {
  const line = (await lines(registry)).find((l) => l.startsWith(`${series} `))
  return line === undefined ? undefined : Number(line.slice(series.length + 1))
}

const messages = NOTIFICATION_METRIC_NAMES.messages
const otp = NOTIFICATION_METRIC_NAMES.otp
const failures = NOTIFICATION_METRIC_NAMES.pushFailures

describe('NotificationMetrics labels', () => {
  it('should count an email send under the registered template key', async () => {
    const { metrics, registry } = setup()

    metrics.onSend({ channel: 'email', outcome: 'sent', seconds: 0.5, template: 'welcome' })

    expect(
      await valueOf(registry, `${messages}{channel="email",outcome="sent",template="welcome"}`)
    ).toBe(1)
    expect(
      await valueOf(
        registry,
        `${NOTIFICATION_METRIC_NAMES.sendDuration}_count{channel="email",template="welcome"}`
      )
    ).toBe(1)
  })

  it('should collapse a template that is not registered to other', async () => {
    const { metrics, registry } = setup()

    metrics.onSend({ channel: 'email', outcome: 'sent', seconds: 1, template: 'jane@acme.com' })
    metrics.onSend({ channel: 'email', outcome: 'failed', seconds: 1, template: 42 as never })

    expect(
      await valueOf(registry, `${messages}{channel="email",outcome="sent",template="other"}`)
    ).toBe(1)
    expect(
      await valueOf(registry, `${messages}{channel="email",outcome="failed",template="other"}`)
    ).toBe(1)
  })

  it('should count a send that names no template, and every push send, under none', async () => {
    const { metrics, registry } = setup()

    metrics.onSend({ channel: 'email', outcome: 'sent', seconds: 1 })
    metrics.onSend({ channel: 'push', outcome: 'sent', seconds: 1, template: 'welcome' })

    expect(
      await valueOf(registry, `${messages}{channel="email",outcome="sent",template="none"}`)
    ).toBe(1)
    expect(
      await valueOf(registry, `${messages}{channel="push",outcome="sent",template="none"}`)
    ).toBe(1)
  })

  it('should start every registered template at zero, and no push series for a template', async () => {
    const { registry } = setup()
    const text = await lines(registry)

    for (const template of [...TEMPLATES, 'none', 'other']) {
      expect(
        await valueOf(
          registry,
          `${messages}{channel="email",outcome="sent",template="${template}"}`
        )
      ).toBe(0)
    }
    expect(text.some((l) => l.includes('channel="push"') && l.includes('template="welcome"'))).toBe(
      false
    )
  })

  it('should count a code event under a registered purpose and collapse any other to other', async () => {
    const { metrics, registry } = setup()

    metrics.onOtp({ event: 'issued', purpose: 'tenant_login' })
    metrics.onOtp({ event: 'failed', purpose: 'jane@acme.com' })
    metrics.onOtp({ event: 'failed', purpose: 7 as never })
    metrics.onOtp({ event: 'verified' })

    expect(await valueOf(registry, `${otp}{event="issued",purpose="tenant_login"}`)).toBe(1)
    expect(await valueOf(registry, `${otp}{event="failed",purpose="other"}`)).toBe(2)
    expect(await valueOf(registry, `${otp}{event="verified",purpose="other"}`)).toBe(1)
  })

  it('should hold the purposes to 100 label values and count the ones past them as other', async () => {
    const perPurpose = Object.fromEntries(Array.from({ length: 150 }, (_v, i) => [`c${i}`, {}]))
    const { metrics, registry } = setup(TEMPLATES, {
      otp: { perPurpose }
    })

    metrics.onOtp({ event: 'issued', purpose: 'c0' })
    metrics.onOtp({ event: 'issued', purpose: 'c149' })

    const purposes = new Set(
      (await lines(registry))
        .filter((l) => l.startsWith(`${otp}{event="issued"`))
        .map((l) => /purpose="([^"]*)"/.exec(l)?.[1])
    )
    expect(purposes.size).toBe(101)
    expect(await valueOf(registry, `${otp}{event="issued",purpose="c0"}`)).toBe(1)
    expect(await valueOf(registry, `${otp}{event="issued",purpose="other"}`)).toBe(1)
    expect(await valueOf(registry, `${otp}{event="issued",purpose="c149"}`)).toBeUndefined()
  })

  it('should know only the canonical purposes and no template when it is given no label sets', async () => {
    const registry = new Registry()
    const metrics = new NotificationMetrics()
    metrics.registerMetrics(registry)

    metrics.onOtp({ event: 'issued', purpose: 'password_reset' })
    metrics.onOtp({ event: 'issued', purpose: 'tenant_login' })
    metrics.onSend({ channel: 'email', outcome: 'sent', seconds: 1, template: 'welcome' })

    expect(await valueOf(registry, `${otp}{event="issued",purpose="password_reset"}`)).toBe(1)
    expect(await valueOf(registry, `${otp}{event="issued",purpose="other"}`)).toBe(1)
    expect(
      await valueOf(registry, `${messages}{channel="email",outcome="sent",template="other"}`)
    ).toBe(1)
  })

  it('should count failed push tokens by closed reason', async () => {
    const { metrics, registry } = setup()

    metrics.onPushFailures({ reasons: { token_unregistered: 3, rate_limited: 1 } })

    expect(await valueOf(registry, `${failures}{reason="token_unregistered"}`)).toBe(3)
    expect(await valueOf(registry, `${failures}{reason="rate_limited"}`)).toBe(1)
    expect(await valueOf(registry, `${failures}{reason="unknown"}`)).toBe(0)
  })

  it('should not hand the counter a zero count', () => {
    const { metrics, registry } = setup()
    const counter = registry.getSingleMetric(failures)
    const inc = jest.spyOn(counter as Counter, 'inc')

    metrics.onPushFailures({ reasons: { rate_limited: 0, token_invalid: 2 } })

    expect(inc.mock.calls).toEqual([[{ reason: 'token_invalid' }, 2]])
    inc.mockRestore()
  })

  it('should start every push failure reason at zero', async () => {
    const { registry } = setup()

    for (const reason of NOTIFICATION_PUSH_FAILURE_REASONS) {
      expect(await valueOf(registry, `${failures}{reason="${reason}"}`)).toBe(0)
    }
  })

  it('should drop a reason outside the closed set and a count that is not a positive integer', async () => {
    const { metrics, registry } = setup()
    const before = await lines(registry)

    metrics.onPushFailures({
      reasons: {
        'jane@acme.com': 1,
        token_invalid: -1,
        message_too_big: 1.5,
        credentials: NaN
      } as never
    })

    expect(await lines(registry)).toEqual(before)
  })

  it('should keep the series it started with however it is fed', async () => {
    const { metrics, registry } = setup()
    const names = async (): Promise<string[]> =>
      (await lines(registry)).map((l) => l.split(' ')[0] as string)
    const before = await names()

    metrics.onSend({ channel: 'email', outcome: 'sent', seconds: 1, template: 'x'.repeat(500) })
    metrics.onOtp({ event: 'issued', purpose: '__proto__' })
    metrics.onPushFailures({ reasons: { constructor: 4 } as never })

    expect(await names()).toEqual(before)
  })

  it('should record nothing, and not throw, before it is registered', () => {
    const metrics = new NotificationMetrics()

    expect(() => {
      metrics.onPushFailures({ reasons: { unknown: 1 } })
    }).not.toThrow()
  })
})

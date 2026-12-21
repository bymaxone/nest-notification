/**
 * Probe run by the smoke test against the BUILT package, never against src: it wires the built
 * observability entry beside the built server entry, sends one email and one template email, issues
 * and refuses one code, and reads the samples from a real @prometheus-io/client registry. It exists because the specs run on
 * src, where there is one copy of every token, and only the built bundles can show that the
 * observability bundle and the server bundle share them. The series it expects are the ones the
 * README metrics table documents: `template` is a registered key, `none` or `other`, and `purpose`
 * is a canonical purpose, a key of `otp.perPurpose` or `other`. Exit code 0 means every assertion held.
 *
 * Run from inside the package root (so the package name resolves to the package under test) with
 * NODE_PATH pointing at a node_modules that holds the optional peers.
 */
'use strict'

require('reflect-metadata')
const { Test } = require('@nestjs/testing')
const { Registry } = require('@prometheus-io/client')

const server = require('@bymax-one/nest-notification')
const observability = require('@bymax-one/nest-notification/observability')

const failures = []
const check = (label, ok) => {
  if (!ok) failures.push(label)
}

// The renderer a template send needs: the default one ships no template.
const renderer = {
  name: 'probe-renderer',
  hasTemplate: async (name) => name === 'welcome',
  render: async () => ({ subject: 'Welcome', html: '<p>Welcome</p>' })
}

const relay = (configured) => ({
  name: 'relay',
  isConfigured: () => configured,
  send: async () => ({ messageId: 'm1' }),
  verify: async () => undefined
})

async function build(provider) {
  return Test.createTestingModule({
    imports: [
      server.BymaxNotificationModule.forRoot({
        email: { provider, defaultFrom: 'noreply@acme.com', templateRenderer: renderer },
        otp: { storage: new server.InMemoryOtpStorage(), resendCooldownSeconds: 0 }
      }),
      observability.NotificationObservabilityModule.register({ templates: ['welcome'] })
    ]
  }).compile()
}

async function main() {
  // import() hands back the bindings require() did, so one wiring below covers both.
  const imported = await import('@bymax-one/nest-notification/observability')
  if (imported.NotificationMetrics !== observability.NotificationMetrics) {
    failures.push('import() and require() give two copies of the observability entry')
  }
  const moduleRef = await build(relay(true))
  const registry = new Registry()
  moduleRef.get(observability.NotificationMetrics).registerMetrics(registry)
  await moduleRef.get(server.EmailService).send({
    tenantId: 'acme',
    to: 'jane@acme.com',
    subject: 'Hello',
    html: '<p>Hello</p>'
  })
  await moduleRef.get(server.EmailService).sendTemplate({
    tenantId: 'acme',
    to: 'jane@acme.com',
    template: 'welcome',
    data: {}
  })
  const otp = moduleRef.get(server.OtpService)
  const scope = { tenantId: 'acme', recipient: 'jane@acme.com', purpose: 'email_verification' }
  await otp.generate({ ...scope, deliverVia: 'manual' })
  await otp.verify({ ...scope, code: 'wrong' })
  const text = await registry.metrics()
  // A sample is found by its name and its whole label set, in any order, so the probe states the
  // series the contract documents and does not depend on how a registry orders the labels.
  const samples = text
    .split('\n')
    .map((line) => /^([a-z_]+)\{(.*)\} (\S+)$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({
      name: match[1],
      labels: new Map([...match[2].matchAll(/([a-z_]+)="([^"]*)"/g)].map((l) => [l[1], l[2]])),
      value: match[3]
    }))
  const count = (name, labels) =>
    samples
      .filter(
        (sample) =>
          sample.name === name &&
          sample.labels.size === Object.keys(labels).length &&
          Object.entries(labels).every(([key, value]) => sample.labels.get(key) === value)
      )
      .map((sample) => sample.value)
      .join(',')
  const messages = 'bymax_notification_messages_total'
  const timed = 'bymax_notification_send_duration_seconds_count'
  const codes = 'bymax_notification_otp_total'
  check(
    'a send that names no template is counted under none',
    count(messages, { channel: 'email', outcome: 'sent', template: 'none' }) === '1'
  )
  check(
    'a send that names no template is timed under none',
    count(timed, { channel: 'email', template: 'none' }) === '1'
  )
  check(
    'a send of a registered template is counted under its key',
    count(messages, { channel: 'email', outcome: 'sent', template: 'welcome' }) === '1'
  )
  check(
    'a send of a registered template is timed under its key',
    count(timed, { channel: 'email', template: 'welcome' }) === '1'
  )
  check(
    'an issued code is counted under its purpose',
    count(codes, { event: 'issued', purpose: 'email_verification' }) === '1'
  )
  check(
    'a refused code is counted under its purpose',
    count(codes, { event: 'failed', purpose: 'email_verification' }) === '1'
  )
  check(
    'the observer token is the one the services read',
    moduleRef.get(server.BYMAX_NOTIFICATION_OBSERVER) !== undefined
  )
  await moduleRef.close()

  const down = await build(relay(false))
  const answer = await down.get(observability.NotificationHealthIndicator).check()
  check('an unconfigured provider is down', JSON.stringify(answer) === '{"status":"down"}')
  await down.close()
}

main()
  .then(() => {
    if (failures.length > 0) {
      console.error(`observability dist probe failed: ${failures.join('; ')}`)
      process.exit(1)
    }
    console.log('observability dist probe: every assertion held')
  })
  .catch((error) => {
    console.error(
      `observability dist probe threw: ${error instanceof Error ? error.message : error}`
    )
    process.exit(2)
  })

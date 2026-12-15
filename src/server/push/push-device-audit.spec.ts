/**
 * @fileoverview What the device audit trail does with a failure that is not the sink's: it is
 * thrown as it is, and a swallowed outcome failure is warned about on the push channel.
 * @layer test
 */

import { Logger } from '@nestjs/common'

import type { INotificationLogRepository } from '../interfaces/notification-log-repository.interface'

const facts = {
  action: 'registered' as const,
  tenantId: 't',
  userId: 'u',
  target: 'd',
  details: {}
}

const sink: INotificationLogRepository = { name: 'sink', create: async () => undefined }

/** The trail, built on a `writeAudit` that is replaced by `write`. */
const trailOn = async (write: (...args: unknown[]) => Promise<void>) => {
  jest.resetModules()
  jest.doMock('../utils/audit-write', () => ({ writeAudit: write }))
  const { PushDeviceAudit } =
    (await import('./push-device-audit')) as typeof import('./push-device-audit')
  const logger = new Logger('trail')
  return {
    trail: new PushDeviceAudit(
      sink,
      logger,
      (id) => `m:${id}`,
      () => 's',
      'T'
    ),
    logger
  }
}

afterEach(() => {
  jest.restoreAllMocks()
  jest.resetModules()
})

describe('PushDeviceAudit.requested', () => {
  it('should throw an error that is not the library audit failure as it is, even with the code of one', async () => {
    const foreign = Object.assign(new Error('not ours'), { code: 'notification.audit_log_failed' })
    const { trail } = await trailOn(async () => {
      throw foreign
    })
    await expect(trail.requested(facts)).rejects.toBe(foreign)
  })

  it('should throw a library error with another code as it is, not as the audit failure', async () => {
    let own: unknown
    const { trail } = await trailOn(async () => {
      const { NotificationException } = await import('../errors/notification-exception')
      own = new NotificationException('NOTIFICATION_AUDIT_FAILED')
      throw own
    })
    const error: unknown = await trail.requested(facts).catch((caught: unknown) => caught)
    expect(error).toBe(own)
    expect(error).toBeDefined()
  })
})

describe('PushDeviceAudit.settled', () => {
  it('should warn on the push channel when the write absorbs a failure, naming no text of it', async () => {
    const lines: unknown[] = []
    jest.spyOn(Logger.prototype, 'warn').mockImplementation((...args: unknown[]) => {
      lines.push(args)
    })
    const { trail } = await trailOn(async (...args: unknown[]) => {
      const warn = args[2] as (error: unknown) => void
      warn(new Error('database says user u is unknown'))
    })
    await trail.settled(facts, 'succeeded')
    expect(JSON.stringify(lines)).toContain('audit entry of the push channel was not confirmed')
    expect(JSON.stringify(lines)).not.toContain('database says')
  })
})

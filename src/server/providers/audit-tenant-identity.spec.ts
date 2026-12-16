/**
 * @fileoverview Two tenants that the audit escaper would turn into one text never share an audit
 * trail: the one with the character is refused where it enters, so the store only ever sees ids it
 * keeps as they are.
 * @layer test
 */

import { Test } from '@nestjs/testing'

import { BymaxNotificationModule } from '../bymax-notification.module'
import type { IPushProvider } from '../interfaces/push-provider.interface'
import { InMemoryPushDeviceStore } from '../push/in-memory-push-device.store'
import { PushDeviceService } from '../push/push-device.service'

import { InMemoryNotificationLogRepository } from './in-memory-notification-log.repository'

/** A tenant id that holds a real line separator, which the escaper writes as the text `\u2028`. */
const SEPARATED = 'A\u2028'
/** The text the escaper writes for it, which is a tenant id of its own. */
const WRITTEN = 'A\\u2028'

const provider: IPushProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async () => ({ results: [] }),
  fetchReceipts: async () => []
}

const boot = async () => {
  const log = new InMemoryNotificationLogRepository()
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxNotificationModule.forRoot({
        push: {
          provider,
          devices: {
            store: new InMemoryPushDeviceStore(),
            idSecret: 'k'.repeat(32),
            maxDevicesPerUser: 3
          }
        },
        audit: { repository: log, swallowErrors: false }
      })
    ]
  }).compile()
  return { log, service: moduleRef.get(PushDeviceService) }
}

const window = (tenantId: string) => ({
  tenantId,
  entryClass: 'activity' as const,
  from: 0,
  to: Date.now() + 60_000,
  limit: 50
})

const device = (tenantId: string) => ({
  tenantId,
  userId: 'u',
  token: 'planted-token-0123456789abcdef',
  platform: 'android' as const
})

describe('a tenant whose id the audit escaper would rewrite', () => {
  it('should be refused, and never share the trail of the tenant named by the rewritten text', async () => {
    const { log, service } = await boot()
    await service.register(device(WRITTEN))
    const before = (await log.query(window(WRITTEN))).items.length

    await expect(service.register(device(SEPARATED))).rejects.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })

    expect(before).toBeGreaterThan(0)
    expect((await log.query(window(WRITTEN))).items).toHaveLength(before)
  })

  it('should be refused as the tenant of a read', async () => {
    const { log } = await boot()

    await expect(log.query(window(SEPARATED))).rejects.toMatchObject({
      code: 'notification.invalid_scope_identifier'
    })
  })

  it('should leave a tenant whose id is the escaped text readable as it was written', async () => {
    const { log, service } = await boot()

    await service.register(device(WRITTEN))

    expect((await log.query(window(WRITTEN))).items.length).toBeGreaterThan(0)
  })
})

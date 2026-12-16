/**
 * @fileoverview Holds `BymaxNotificationModule` to keeping a purpose the reader cannot name out of
 * the host's store, on every way the module is given a repository: an instance or a class, through
 * `forRoot` and through `forRootAsync`. `forRootAsync` takes no `useClass` or `useExisting` for the
 * module itself, and the repository option has no factory form, so these four are every path.
 * @layer infrastructure
 */

import type { CallHandler, DynamicModule } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { firstValueFrom, of } from 'rxjs'

import { BymaxNotificationModule } from './bymax-notification.module'
import { rpcContext } from './interceptors/__tests__/execution-context'
import { NotificationAuditInterceptor } from './interceptors/notification-audit.interceptor'
import type {
  BymaxNotificationModuleOptions,
  IEmailProvider,
  INotificationLogRepository
} from './interfaces'
import type { NotificationLogEntry } from './interfaces/notification-log-repository.interface'
import { InMemoryOtpStorage } from './providers/in-memory-otp.storage'

const emailProvider: IEmailProvider = {
  name: 'fake',
  isConfigured: () => true,
  send: async () => ({ messageId: 'm1' })
}

/** What every repository below received, whichever form the module was given it in. */
const received: NotificationLogEntry[] = []

class HostRepository implements INotificationLogRepository {
  readonly name = 'host'
  async create(entry: NotificationLogEntry): Promise<void> {
    received.push(entry)
  }
}

const optionsFor = (
  repository: INotificationLogRepository | (new () => INotificationLogRepository)
): BymaxNotificationModuleOptions => ({
  email: { provider: emailProvider, defaultFrom: 'noreply@acme.com' },
  otp: { storage: new InMemoryOtpStorage() },
  audit: { repository }
})

const PATHS: ReadonlyArray<readonly [string, () => DynamicModule]> = [
  [
    'forRoot with an instance',
    () => BymaxNotificationModule.forRoot(optionsFor(new HostRepository()))
  ],
  ['forRoot with a class', () => BymaxNotificationModule.forRoot(optionsFor(HostRepository))],
  [
    'forRootAsync with an instance',
    () =>
      BymaxNotificationModule.forRootAsync({ useFactory: () => optionsFor(new HostRepository()) })
  ],
  [
    'forRootAsync with a class',
    () => BymaxNotificationModule.forRootAsync({ useFactory: () => optionsFor(HostRepository) })
  ]
]

/** The purpose the host's store holds after an e-mail dispatch named `template`. */
async function purposeStored(build: () => DynamicModule, template: string): Promise<unknown> {
  received.length = 0
  const moduleRef = await Test.createTestingModule({
    imports: [build()],
    providers: [NotificationAuditInterceptor]
  }).compile()
  const handler: CallHandler = { handle: () => of({ messageId: 'm1' }) }
  const context = rpcContext({
    channel: 'email',
    tenantId: 'tenant_a',
    payload: { recipient: 'jane@acme.com', template }
  })

  await firstValueFrom(moduleRef.get(NotificationAuditInterceptor).intercept(context, handler))

  expect(received).toHaveLength(1)
  return received[0]?.purpose
}

describe.each(PATHS)('%s', (_name, build) => {
  it.each([
    ['a plain template name', 'welcome/v2', 'welcome/v2'],
    ['a name the audit log would rewrite', 'welcome v2', undefined],
    ['a name with a line break', 'welcome\nv2', undefined],
    ['a name over the bound', 'a'.repeat(65), undefined]
  ])('should hand the host store %s as %j', async (_case, template, stored) => {
    expect(await purposeStored(build, template)).toBe(stored)
  })
})

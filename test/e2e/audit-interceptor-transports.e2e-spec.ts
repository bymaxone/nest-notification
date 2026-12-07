/**
 * @fileoverview The audit interceptor over a real Nest HTTP app and a real TCP microservice.
 * @layer test
 *
 * Nest decides what an interceptor is handed per transport, so these cases run Nest's own
 * server and client instead of a double of the execution context.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Module,
  Post,
  UseInterceptors
} from '@nestjs/common'
import type { INestApplication, INestMicroservice, PipeTransform } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import {
  ClientProxyFactory,
  MessagePattern,
  Payload,
  RpcException,
  Transport
} from '@nestjs/microservices'
import type { ClientProxy } from '@nestjs/microservices'
import type { AddressInfo, Server } from 'node:net'
import { firstValueFrom } from 'rxjs'

import {
  BymaxNotificationModule,
  NoOpEmailProvider,
  NotificationAuditInterceptor,
  NotificationService
} from '@bymax-one/nest-notification'
import type {
  INotificationLogRepository,
  NotificationLogEntry,
  NotificationRequest
} from '@bymax-one/nest-notification'

const entries: NotificationLogEntry[] = []
const repository: INotificationLogRepository = {
  name: 'memory-audit',
  create: async (entry: NotificationLogEntry): Promise<void> => {
    entries.push(entry)
  }
}
const resolver = jest.fn((req: NotificationRequest): string => String(req.headers['x-tenant-id']))

const dispatch = {
  channel: 'email',
  tenantId: 'body_tenant',
  payload: { to: 'maria@x.com', template: 'welcome' }
}

class RejectingPipe implements PipeTransform {
  transform(): never {
    throw new BadRequestException('rejected')
  }
}

@Controller()
@UseInterceptors(NotificationAuditInterceptor)
class NotifyController {
  @Post('notify')
  notify(@Body() _body: unknown): { ok: boolean } {
    return { ok: true }
  }

  @Post('refuse')
  refuse(@Body() _body: unknown): never {
    throw new Error('refused maria@x.com')
  }

  @Post('piped')
  piped(@Body(new RejectingPipe()) _body: unknown): never {
    throw new Error('unreachable')
  }

  @MessagePattern('notify')
  handle(@Payload() _data: unknown): string {
    return 'ok'
  }

  @MessagePattern('refuse')
  reject(@Payload() _data: unknown): never {
    throw new RpcException('refused')
  }
}

const channels = {
  email: { provider: new NoOpEmailProvider(), defaultFrom: 'noreply@acme.com' },
  audit: { repository }
}

@Module({
  imports: [
    BymaxNotificationModule.forRoot({ global: { tenantIdResolver: resolver }, ...channels })
  ],
  controllers: [NotifyController]
})
class AppModule {}

@Module({
  imports: [BymaxNotificationModule.forRoot(channels)],
  controllers: [NotifyController]
})
class NoResolverModule {}

const claimed = {
  tenantId: '',
  metadata: {
    interceptedBy: 'NotificationAuditInterceptor',
    claimedTenantId: 'body_tenant'
  }
}

beforeEach(() => {
  entries.length = 0
})

describe('NotificationAuditInterceptor over HTTP', () => {
  let app: INestApplication
  let url: string

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false })
    await app.listen(0, '127.0.0.1')
    url = await app.getUrl()
  })
  afterAll(async () => {
    await app.close()
  })

  const post = (path: string, body: unknown): Promise<Response> =>
    fetch(`${url}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tenant-id': 'trusted' },
      body: JSON.stringify(body)
    })

  it('records a dispatch sent in the request body, under the resolved tenant', async () => {
    const response = await post('notify', dispatch)

    expect(response.status).toBe(201)
    expect(entries).toEqual([
      expect.objectContaining({
        tenantId: 'trusted',
        channel: 'email',
        verb: 'sent',
        recipient: 'maria@x.com',
        purpose: 'welcome'
      })
    ])
    expect(resolver).toHaveBeenCalledWith(expect.objectContaining({ body: dispatch }))
  })

  it('records a failed entry when the handler rejects the dispatch', async () => {
    const response = await post('refuse', dispatch)

    expect(response.status).toBe(500)
    expect(entries).toEqual([expect.objectContaining({ tenantId: 'trusted', verb: 'failed' })])
  })

  // Interceptors wrap pipes, so the body is read as it arrived.
  it('records a failed entry for a request a pipe rejects', async () => {
    const response = await post('piped', dispatch)

    expect(response.status).toBe(400)
    expect(entries).toEqual([expect.objectContaining({ tenantId: 'trusted', verb: 'failed' })])
  })

  it('records nothing, and asks no resolver, for a body that is not a dispatch', async () => {
    const response = await post('notify', { hello: 'world' })

    expect(response.status).toBe(201)
    expect(entries).toEqual([])
    expect(resolver).not.toHaveBeenCalled()
  })
})

describe('NotificationAuditInterceptor over HTTP with no tenant resolver', () => {
  let app: INestApplication

  beforeAll(async () => {
    app = await NestFactory.create(NoResolverModule, { logger: false })
    await app.listen(0, '127.0.0.1')
  })
  afterAll(async () => {
    await app.close()
  })

  it('files a request under no tenant, whatever its body names', async () => {
    const response = await fetch(`${await app.getUrl()}/notify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(dispatch)
    })

    expect(response.status).toBe(201)
    expect(entries).toEqual([expect.objectContaining({ ...claimed, verb: 'sent' })])
  })

  // The in-process caller is the application itself, so its tenant is the entry's tenant.
  it('still files an in-process dispatch under the tenant the application passed', async () => {
    await app.get(NotificationService).dispatch({
      channel: 'email',
      tenantId: 'acme',
      payload: { to: 'maria@x.com', subject: 'Hi', html: '<p>Hi</p>' }
    })

    expect(entries).toEqual([expect.objectContaining({ tenantId: 'acme', verb: 'sent' })])
    expect(entries[0]?.metadata).toBeUndefined()
  })
})

describe('NotificationAuditInterceptor over a TCP microservice', () => {
  let service: INestMicroservice
  let client: ClientProxy

  beforeAll(async () => {
    service = await NestFactory.createMicroservice(AppModule, {
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
      logger: false
    })
    await service.listen()
    const { port } = service.unwrap<Server>().address() as AddressInfo
    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port }
    })
    await client.connect()
  })
  afterAll(async () => {
    client.close()
    await service.close()
  })

  it('files a message under no tenant and never hands the message to the resolver', async () => {
    await firstValueFrom(client.send<string>('notify', dispatch))

    expect(entries).toEqual([expect.objectContaining({ ...claimed, verb: 'sent' })])
    expect(resolver).not.toHaveBeenCalled()
  })

  it('records a failed entry for a rejected message', async () => {
    await expect(firstValueFrom(client.send('refuse', dispatch))).rejects.toBeDefined()

    expect(entries).toEqual([expect.objectContaining({ ...claimed, verb: 'failed' })])
    expect(resolver).not.toHaveBeenCalled()
  })
})

/**
 * @fileoverview The module inside a real code-first GraphQL host.
 * @layer test
 *
 * `@nestjs/graphql` walks every provider and reads `instance.constructor`, so a provider value with
 * no constructor stops the host at boot.
 */

import { ApolloDriver } from '@nestjs/apollo'
import type { ApolloDriverConfig } from '@nestjs/apollo'
import { Module } from '@nestjs/common'
import type { DynamicModule } from '@nestjs/common'
import { ModulesContainer, NestFactory } from '@nestjs/core'
import { GraphQLModule, Query, Resolver } from '@nestjs/graphql'

import {
  BymaxNotificationModule,
  InMemoryOtpStorage,
  NoOpEmailProvider,
  NoOpNotificationLogRepository
} from '@bymax-one/nest-notification'
import type { BymaxNotificationModuleOptions, IPushProvider } from '@bymax-one/nest-notification'

const pushProvider: IPushProvider = {
  name: 'stub-push',
  isConfigured: () => true,
  send: async () => ({ results: [] })
}

// Every channel, so that every provider the module can register is walked.
const options = (): BymaxNotificationModuleOptions => ({
  email: { provider: new NoOpEmailProvider(), defaultFrom: 'noreply@acme.com' },
  otp: { storage: new InMemoryOtpStorage() },
  push: { provider: pushProvider },
  audit: { repository: new NoOpNotificationLogRepository() }
})

@Resolver()
class ProbeResolver {
  @Query(() => String)
  probe(): string {
    return 'ok'
  }
}

const registrations: [string, () => DynamicModule][] = [
  ['forRoot', () => BymaxNotificationModule.forRoot(options())],
  ['forRootAsync', () => BymaxNotificationModule.forRootAsync({ useFactory: options })]
]

describe.each(registrations)('code-first GraphQL host (%s)', (_name, register) => {
  it('boots, answers a query and holds no provider without a constructor', async () => {
    @Module({
      imports: [
        register(),
        GraphQLModule.forRoot<ApolloDriverConfig>({ driver: ApolloDriver, autoSchemaFile: true })
      ],
      providers: [ProbeResolver]
    })
    class Host {}

    const app = await NestFactory.create(Host, { logger: false, abortOnError: false })
    try {
      await app.listen(0, '127.0.0.1')
      const response = await fetch(`${await app.getUrl()}/graphql`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ probe }' })
      })
      expect(await response.json()).toEqual({ data: { probe: 'ok' } })

      const bare = [...app.get(ModulesContainer).values()].flatMap((module) =>
        [...module.providers]
          .filter(([, { instance }]) => typeof instance === 'object' && instance !== null)
          .filter(([, { instance }]) => (instance as object).constructor === undefined)
          .map(([token]) => String(token))
      )
      expect(bare).toEqual([])
    } finally {
      await app.close()
    }
  })
})

/**
 * @fileoverview Every value a writer can record in an audit entry is found again by the filter
 * that names it, and the filter answers no value a writer could not have recorded.
 * @layer test
 */

import type {
  NotificationLogChannel,
  NotificationLogEntry,
  NotificationLogQuery,
  NotificationLogVerb
} from '../interfaces/notification-log-repository.interface'
import { classOfEntry, NOTIFICATION_LOG_VERB_CLASS } from '../utils/notification-log-class'

import { isRecordablePurpose } from '../utils/tenant-scope'

import { EscapingLogRepository } from './escaping-log-repository'
import { InMemoryNotificationLogRepository } from './in-memory-notification-log.repository'

const NOW = 1_700_000_000_000

/** Every printable ASCII character and a few others, so each writer's alphabet is covered. */
const ALPHABET = [
  ...Array.from({ length: 0x7f - 0x20 }, (_, index) => String.fromCharCode(0x20 + index)),
  '\n',
  ' ',
  'é'
]

/** Candidates: one character between two letters, and each length at the writers' bound. */
const CANDIDATES = [
  ...ALPHABET.map((character) => `a${character}b`),
  'a'.repeat(1),
  'a'.repeat(64),
  'a'.repeat(65),
  'welcome/v2',
  'Order.Receipt',
  ''
]

function entry(change: Partial<NotificationLogEntry>): NotificationLogEntry {
  return {
    timestamp: NOW,
    tenantId: 'acme',
    channel: 'email',
    verb: 'sent',
    recipient: 'j***@example.com',
    providerName: 'p',
    ...change
  }
}

function ask(change: Partial<NotificationLogQuery> = {}): NotificationLogQuery {
  return {
    tenantId: 'acme',
    entryClass: 'delivery',
    from: NOW - 1,
    to: NOW + 1_000,
    limit: 10,
    ...change
  }
}

function make(): InMemoryNotificationLogRepository {
  return new InMemoryNotificationLogRepository({ now: () => NOW })
}

describe('what the reader filters on is what the writers record', () => {
  it('should leave a purpose out or keep it findable by that exact text, for any text a writer gives', async () => {
    const lost: string[] = []
    for (const purpose of CANDIDATES) {
      const repo = make()
      await new EscapingLogRepository(repo).create(entry({ purpose }))
      const [held] = (await repo.query(ask())).items
      const found = (await repo.query(ask({ purpose: held?.purpose ?? purpose })).catch(() => null))
        ?.items.length
      const keptWhole = held?.purpose === purpose && found === 1
      const left = held !== undefined && held.purpose === undefined && !isRecordablePurpose(purpose)
      if (!keptWhole && !left) lost.push(JSON.stringify(purpose))
    }

    expect(lost).toEqual([])
  })

  it.each([
    ['welcome/v2', 'welcome/v2'],
    ['Order.Receipt', 'Order.Receipt'],
    ['a'.repeat(64), 'a'.repeat(64)],
    ['a\u2028b', undefined],
    ['a\nb', undefined],
    ['a'.repeat(65), undefined],
    ['', undefined]
  ])('should record the purpose %j as %j', async (purpose, recorded) => {
    const repo = make()
    await new EscapingLogRepository(repo).create(entry({ purpose }))

    const [held] = (await repo.query(ask())).items

    expect(held?.purpose).toBe(recorded)
  })

  it('should not find an entry by a purpose it does not hold', async () => {
    const repo = make()
    await repo.create(entry({ purpose: 'welcome/v2' }))

    expect((await repo.query(ask({ purpose: 'welcome/v' }))).items).toHaveLength(0)
  })

  it.each(Object.keys(NOTIFICATION_LOG_VERB_CLASS))(
    'should find an entry of the verb %s by its class and by the verb',
    async (name) => {
      const verb = name as NotificationLogVerb
      const written = entry({ verb, channel: 'push' })
      const repo = make()
      await repo.create(written)

      const page = await repo.query(ask({ entryClass: classOfEntry(written), verbs: [verb] }))

      expect(page.items).toHaveLength(1)
    }
  )

  it.each<NotificationLogChannel>(['email', 'otp', 'sms', 'push', 'in_app'])(
    'should find an entry of the channel %s by that channel',
    async (channel) => {
      const written = entry({ channel })
      const repo = make()
      await repo.create(written)

      const page = await repo.query(ask({ entryClass: classOfEntry(written), channels: [channel] }))

      expect(page.items).toHaveLength(1)
    }
  )

  it('should find an entry with no tenant in the platform list, and one with a tenant in both', async () => {
    const repo = make()
    await repo.create(entry({ tenantId: '' }))
    await repo.create(entry({ tenantId: 'acme' }))

    expect((await repo.query(ask({ tenantId: null }))).items).toHaveLength(2)
    expect((await repo.query(ask({ tenantId: 'acme' }))).items).toHaveLength(1)
  })
})

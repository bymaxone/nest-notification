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
import { INBOX_ITEM_TYPE } from '../inbox/inbox-item'
import { PUSH_CATEGORY } from '../push/push-user-input'
import { classOfEntry, NOTIFICATION_LOG_VERB_CLASS } from '../utils/notification-log-class'
import { purposeProblem } from '../utils/tenant-scope'

import { InMemoryNotificationLogRepository } from './in-memory-notification-log.repository'

const NOW = 1_700_000_000_000

/** What each writer of a `purpose` accepts: the OTP purpose, the push category, the inbox type. */
const WRITERS: ReadonlyArray<readonly [string, (value: string) => boolean]> = [
  ['an OTP purpose', (value) => purposeProblem(value) === undefined],
  ['a push category', (value) => PUSH_CATEGORY.test(value)],
  ['an inbox item type', (value) => INBOX_ITEM_TYPE.test(value)]
]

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
  'a'.repeat(65)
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
  describe.each(WRITERS)('purpose written as %s', (_name, accepts) => {
    it('should find the entry by the exact purpose, for every value the writer accepts', async () => {
      const notFound: string[] = []
      for (const purpose of CANDIDATES.filter(accepts)) {
        const repo = make()
        await repo.create(entry({ purpose }))
        const page = await repo.query(ask({ purpose }))
        if (page.items.length !== 1) notFound.push(JSON.stringify(purpose))
      }

      expect(notFound).toEqual([])
    })
  })

  it('should refuse a purpose that no writer accepts, and accept every one a writer does', async () => {
    const wrong: string[] = []
    for (const purpose of CANDIDATES) {
      const written = WRITERS.some(([, accepts]) => accepts(purpose))
      const answered = await make()
        .query(ask({ purpose }))
        .then(
          () => true,
          () => false
        )
      if (written !== answered) wrong.push(JSON.stringify(purpose))
    }

    expect(wrong).toEqual([])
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

/**
 * @fileoverview What decides that the admin subpath has a delivery log to write to or read from.
 * @layer admin
 */

import {
  InMemoryNotificationLogRepository,
  NoOpNotificationLogRepository
} from '@bymax-one/nest-notification'
import type { INotificationLogRepository } from '@bymax-one/nest-notification'

import { NotificationCapabilitiesContributor } from '../server/bymax-notification.capabilities'
import { resolveOptions } from '../server/config/resolved-options'
import { holdsDeliveryLog } from './admin-delivery-log'

class EmptySubclass extends NoOpNotificationLogRepository {}
class OverridingSubclass extends NoOpNotificationLogRepository {
  override async create(): Promise<void> {}
}

const shapes: ReadonlyArray<readonly [string, () => INotificationLogRepository, boolean]> = [
  ['the stock no-op repository', () => new NoOpNotificationLogRepository(), false],
  ['an empty subclass of it, which still discards', () => new EmptySubclass(), false],
  ['a subclass that overrides create', () => new OverridingSubclass(), true],
  [
    'an object that implements the interface on its own',
    () => ({ name: 'own', create: async () => {} }),
    true
  ],
  ['the in-memory repository', () => new InMemoryNotificationLogRepository(), true],
  [
    'a no-op instance given its own create',
    () => Object.assign(new NoOpNotificationLogRepository(), { create: async () => {} }),
    true
  ]
]

describe('holdsDeliveryLog', () => {
  it.each(shapes)('reads %s', (_label, build, expected) => {
    expect(holdsDeliveryLog(build())).toBe(expected)
  })

  it('reads an absent repository as no log', () => {
    expect(holdsDeliveryLog(null)).toBe(false)
  })

  it.each(shapes)('answers as the capability contribution does for %s', (_label, build) => {
    const repository = build()
    const contribution = new NotificationCapabilitiesContributor(
      resolveOptions({}),
      repository
    ).contributeCapabilities()
    const flag = contribution.capabilities.find(({ name }) => name === 'notification.deliveryLog')

    expect(holdsDeliveryLog(repository)).toBe(flag?.isEnabled)
  })
})

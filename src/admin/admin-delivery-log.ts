/**
 * @fileoverview Whether a repository holds a delivery log, decided by the `create` it runs.
 * @layer admin
 */

import { NoOpNotificationLogRepository } from '@bymax-one/nest-notification'
import type { INotificationLogRepository } from '@bymax-one/nest-notification'

/** The `create` the no-op repository runs, which every class that extends it inherits unless it overrides it. */
const NO_OP_CREATE = NoOpNotificationLogRepository.prototype.create

/**
 * Whether the repository keeps what it is given. The class is no proxy for that: one that extends the
 * no-op repository and overrides `create` is a host log, and one that inherits the discarding
 * `create` is not. The capability contribution of the server decides the same way.
 *
 * @param repository - The repository the host configured, or `null` when none was injected.
 * @returns `true` only for a repository whose `create` is not the no-op one.
 */
export function holdsDeliveryLog(
  repository: INotificationLogRepository | null
): repository is INotificationLogRepository {
  return repository !== null && repository.create !== NO_OP_CREATE
}

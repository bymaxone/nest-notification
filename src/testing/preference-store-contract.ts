/**
 * @fileoverview Executable contract for third-party `INotificationPreferenceStore` implementations.
 * @layer testing
 *
 * A type cannot check that a write is a compare-and-set, that a version is never issued twice for
 * one row, or that two tenants never meet. The cases below are plain async functions that throw on
 * violation, so they run under any test runner:
 *
 * ```ts
 * for (const { name, run } of notificationPreferenceStoreContract(() => new MyStore(client))) {
 *   it(name, run)
 * }
 * ```
 */

import { randomUUID } from 'node:crypto'

import type {
  INotificationPreferenceStore,
  PreferencesWrite,
  StoredPreferences
} from '../server/interfaces/notification-preference-store.interface'

/** One executable obligation. `run` throws when the store violates it. */
export interface PreferenceStoreContractCase {
  /** What the case checks, suitable as a test title. */
  name: string
  /** Runs the case against a fresh store; throws on violation. */
  run: () => Promise<void>
}

/** Builds the store under test; it is called once per case. */
export type PreferenceStoreFactory = () =>
  INotificationPreferenceStore | Promise<INotificationPreferenceStore>

// Read from the global once, when the module loads.
const stringify = JSON.stringify

/** Concurrency of the compare-and-set cases: enough to lose a race that exists. */
const RACERS = 25

const FIRST: PreferencesWrite = {
  overrides: { 'contract.event': { email: false } },
  updatedAt: 1_000
}
const SECOND: PreferencesWrite = {
  overrides: { 'contract.event': { push: false, in_app: true } },
  updatedAt: 2_000
}

/** The keys one case owns, so runs against one backend do not see each other. */
interface Scope {
  tenantId: string
  otherTenantId: string
  userId: string
  otherUserId: string
}

type Body = (store: INotificationPreferenceStore, scope: Scope) => Promise<void>

function check(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`INotificationPreferenceStore contract violated: ${message}`)
  }
}

/**
 * One entry per cell, sorted, then the time: two rows that hold the same print the same, whatever
 * the order of their keys and whichever prototype their objects have.
 */
function printed({ overrides, updatedAt }: PreferencesWrite): string {
  const lines = Object.entries(overrides).flatMap(([key, cells]) =>
    Object.entries(cells).map(
      ([channel, value]) => `${key} ${channel} ${typeof value} ${String(value)}`
    )
  )
  return stringify([lines.sort(), updatedAt])
}

/** Reads the row and fails unless there is one. */
async function row(
  store: INotificationPreferenceStore,
  tenantId: string,
  userId: string
): Promise<StoredPreferences> {
  const value = await store.get(tenantId, userId)
  check(value !== null, 'get answered null for a row that was written')
  return value as StoredPreferences
}

/** Creates the row of the case and answers its version. */
async function created(store: INotificationPreferenceStore, scope: Scope): Promise<number> {
  check(
    (await store.set(scope.tenantId, scope.userId, FIRST, null)) === true,
    'a create was refused'
  )
  return (await row(store, scope.tenantId, scope.userId)).version
}

const absent: Body = async (store, { tenantId, userId }) => {
  check((await store.get(tenantId, userId)) === null, 'get answered a row nobody wrote')
  await store.delete(tenantId, userId)
}

const create: Body = async (store, scope) => {
  const version = await created(store, scope)
  check(Number.isSafeInteger(version) && version > 0, 'a version must be a positive safe integer')
  const value = await row(store, scope.tenantId, scope.userId)
  check(printed(value) === printed(FIRST), 'get did not answer what was written')
}

const createOnly: Body = async (store, scope) => {
  await created(store, scope)
  check(
    (await store.set(scope.tenantId, scope.userId, SECOND, null)) === false,
    'expectedVersion null must write only when there is no row'
  )
  const value = await row(store, scope.tenantId, scope.userId)
  check(printed(value) === printed(FIRST), 'a refused create changed the row')
}

const update: Body = async (store, scope) => {
  const version = await created(store, scope)
  check(
    (await store.set(scope.tenantId, scope.userId, SECOND, version)) === true,
    'a write with the current version was refused'
  )
  const value = await row(store, scope.tenantId, scope.userId)
  check(value.version === version + 1, 'a write must add one to the version')
  check(printed(value) === printed(SECOND), 'a write must replace the overrides')
}

/** Versions start near 1.8e15 in the reference stores: a lost digit shows on a run of writes. */
const manyUpdates: Body = async (store, scope) => {
  let version = await created(store, scope)
  for (const value of [SECOND, FIRST, SECOND, FIRST]) {
    check(
      (await store.set(scope.tenantId, scope.userId, value, version)) === true,
      'a write with the current version was refused'
    )
    const next = (await row(store, scope.tenantId, scope.userId)).version
    check(next === version + 1, 'every write must add one to the version')
    version = next
  }
}

const stale: Body = async (store, scope) => {
  const version = await created(store, scope)
  await store.set(scope.tenantId, scope.userId, SECOND, version)
  check(
    (await store.set(scope.tenantId, scope.userId, FIRST, version)) === false,
    'a write with a stale version was accepted'
  )
  const value = await row(store, scope.tenantId, scope.userId)
  check(printed(value) === printed(SECOND), 'a refused write changed the row')
}

const updateAbsent: Body = async (store, { tenantId, userId }) => {
  check(
    (await store.set(tenantId, userId, FIRST, 1)) === false,
    'a write expecting a version was accepted where there is no row'
  )
  check((await store.get(tenantId, userId)) === null, 'a refused write created a row')
}

const recreate: Body = async (store, scope) => {
  const first = await created(store, scope)
  await store.set(scope.tenantId, scope.userId, SECOND, first)
  await store.delete(scope.tenantId, scope.userId)
  check((await store.get(scope.tenantId, scope.userId)) === null, 'delete left the row')
  const version = await created(store, scope)
  check(version > first + 1, 'a recreated row reused a version of the deleted one')
  for (const old of [first, first + 1]) {
    check(
      (await store.set(scope.tenantId, scope.userId, SECOND, old)) === false,
      'a version of a deleted row was accepted by the recreated one'
    )
  }
}

/** Runs {@link RACERS} writes at once and answers how many were accepted. */
async function race(write: () => Promise<boolean>): Promise<number> {
  const answers = await Promise.all(Array.from({ length: RACERS }, write))
  return answers.filter((answer) => answer === true).length
}

const racedCreate: Body = async (store, { tenantId, userId }) => {
  const accepted = await race(() => store.set(tenantId, userId, FIRST, null))
  check(accepted === 1, `of ${String(RACERS)} concurrent creates exactly one must win`)
}

const racedUpdate: Body = async (store, scope) => {
  const version = await created(store, scope)
  const accepted = await race(() => store.set(scope.tenantId, scope.userId, SECOND, version))
  check(accepted === 1, `of ${String(RACERS)} concurrent writes exactly one must win`)
}

/** `deleteIfVersion` is optional on the port: a store without it is held to no rule about it. */
const conditionalDelete: Body = async (store, scope) => {
  const { tenantId, otherTenantId, userId, otherUserId } = scope
  if (store.deleteIfVersion === undefined) {
    return
  }
  const remove = store.deleteIfVersion.bind(store)
  check(
    (await remove(tenantId, userId, 1)) === false,
    'a conditional delete of a row nobody wrote answered true'
  )
  const first = await created(store, scope)
  await store.set(tenantId, userId, SECOND, first)
  check(
    (await remove(tenantId, userId, first)) === false,
    'a conditional delete accepted a version the row had moved past'
  )
  const current = await row(store, tenantId, userId)
  check(
    current.version === first + 1 && printed(current) === printed(SECOND),
    'a refused conditional delete changed the row'
  )
  await store.set(otherTenantId, userId, FIRST, null)
  await store.set(tenantId, otherUserId, FIRST, null)
  check(
    (await remove(tenantId, userId, current.version)) === true,
    'a conditional delete refused the version the row holds'
  )
  check((await store.get(tenantId, userId)) === null, 'a conditional delete left the row')
  check(
    (await store.get(otherTenantId, userId)) !== null &&
      (await store.get(tenantId, otherUserId)) !== null,
    'a conditional delete reached a neighbour'
  )
  check(
    (await remove(tenantId, userId, current.version)) === false,
    'a second delete answered true'
  )
  const version = await created(store, scope)
  check(version > current.version, 'a recreated row reused a version of the deleted one')
  check(
    (await remove(tenantId, userId, current.version)) === false,
    'a version of a deleted row removed the recreated one'
  )
}

const racedConditionalDelete: Body = async (store, scope) => {
  if (store.deleteIfVersion === undefined) {
    return
  }
  const remove = store.deleteIfVersion.bind(store)
  const version = await created(store, scope)
  const removed = await race(() => remove(scope.tenantId, scope.userId, version))
  check(removed === 1, `of ${String(RACERS)} concurrent conditional deletes exactly one must win`)
}

const isolation: Body = async (store, scope) => {
  const { tenantId, otherTenantId, userId, otherUserId } = scope
  const version = await created(store, scope)
  check((await store.get(otherTenantId, userId)) === null, 'another tenant read the row')
  check((await store.get(tenantId, otherUserId)) === null, 'another user read the row')
  const untouched = async (after: string): Promise<void> => {
    const value = await store.get(tenantId, userId)
    check(value !== null && value.version === version && printed(value) === printed(FIRST), after)
  }
  const neighbours = [
    ['tenant', otherTenantId, userId],
    ['user', tenantId, otherUserId]
  ] as const
  for (const [axis, tenant, user] of neighbours) {
    await store.set(tenant, user, SECOND, null)
    await untouched(`a create for another ${axis} reached the row`)
    const other = await row(store, tenant, user)
    await store.set(tenant, user, SECOND, other.version)
    await untouched(`an update for another ${axis} reached the row`)
    await store.delete(tenant, user)
    await untouched(`a delete for another ${axis} reached the row`)
  }
}

const boundaries: Body = async (store, { tenantId }) => {
  await store.set(`${tenantId}:a`, 'b', FIRST, null)
  check(
    (await store.get(tenantId, 'a:b')) === null,
    'two (tenantId, userId) splits of the same characters share a row'
  )
}

const CASES: ReadonlyArray<readonly [string, Body]> = [
  ['answers null for a row nobody wrote, and deletes it without failing', absent],
  ['creates a row and reads it back with a positive version', create],
  ['treats expectedVersion null as create-only', createOnly],
  ['replaces the row under the current version and adds one to it', update],
  ['adds exactly one to the version on every one of several writes', manyUpdates],
  ['refuses a stale version and leaves the row alone', stale],
  ['refuses a version where there is no row', updateAbsent],
  ['never accepts a version of a deleted row on the recreated one', recreate],
  ['lets exactly one of many concurrent creates win', racedCreate],
  ['lets exactly one of many concurrent writes of one version win', racedUpdate],
  ['deletes the row only under the version it holds, when the store can', conditionalDelete],
  ['lets exactly one of many concurrent conditional deletes win', racedConditionalDelete],
  ['keeps tenants and users apart', isolation],
  ['does not join tenantId and userId into an ambiguous key', boundaries]
]

/**
 * Builds the contract cases for one store implementation.
 *
 * @param factory - Returns the store under test; called once per case.
 * @returns The cases, each throwing on violation.
 */
export function notificationPreferenceStoreContract(
  factory: PreferenceStoreFactory
): PreferenceStoreContractCase[] {
  return CASES.map(([name, body]) => ({
    name,
    run: async (): Promise<void> => {
      const run = `nest_notification_contract_${randomUUID()}`
      await body(await factory(), {
        tenantId: `${run}_tenant_a`,
        otherTenantId: `${run}_tenant_b`,
        userId: `${run}_user_a`,
        otherUserId: `${run}_user_b`
      })
    }
  }))
}

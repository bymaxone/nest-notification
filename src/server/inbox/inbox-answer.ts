/**
 * @fileoverview Holds what an inbox store answers to the shape the service reads.
 * @layer utils
 */

import type { InboxItemView, InboxTarget } from '../../shared/types/inbox.types'
import type { InboxScope } from '../interfaces/inbox.interface'
import { readName } from '../utils/read-options'
import { isItemId } from './inbox-cursor'

/** The refusal of an answer of the wrong kind; the caller reports it as the store's failure. */
function refuse(): never {
  throw new TypeError('The inbox store answered something that is not what was asked')
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : refuse()
}

function itemId(value: unknown): string {
  return isItemId(value) ? value : refuse()
}

function instant(value: unknown): number {
  return Number.isFinite(value) ? (value as number) : refuse()
}

function targetOf(value: unknown): InboxTarget {
  if (typeof value !== 'object' || value === null) {
    return refuse()
  }
  const kind = readName(value, 'kind')
  if (kind === 'none') {
    return { kind }
  }
  return kind === 'route' ? { kind, path: text(readName(value, 'path')) } : refuse()
}

/** One item of the pair asked about, without the pair; an item of another pair is refused. */
function viewOf(entry: unknown, scope: InboxScope): InboxItemView {
  if (typeof entry !== 'object' || entry === null) {
    return refuse()
  }
  const read = (name: string): unknown => readName(entry, name)
  if (read('tenantId') !== scope.tenantId || read('userId') !== scope.userId) {
    return refuse()
  }
  const body = read('body')
  const target = read('target')
  const readAt = read('readAt')
  return {
    id: itemId(read('id')),
    type: text(read('type')),
    title: text(read('title')),
    ...(body === undefined ? {} : { body: text(body) }),
    ...(target === undefined ? {} : { target: targetOf(target) }),
    createdAt: instant(read('createdAt')),
    readAt: readAt === null ? null : instant(readAt)
  }
}

/**
 * @param answer - What `list` answered.
 * @param limit - The most items that were asked for.
 * @param scope - Whose items were asked for.
 * @returns A copy of the items, each read once.
 * @throws TypeError For anything that is not at most `limit` items of that pair.
 */
export function itemsOf(answer: unknown, limit: number, scope: InboxScope): InboxItemView[] {
  if (!Array.isArray(answer) || answer.length > limit) {
    return refuse()
  }
  return Array.from({ length: answer.length }, (_, index) => viewOf(readName(answer, index), scope))
}

/**
 * @param answer - What a counting method answered.
 * @returns The count.
 * @throws TypeError For anything that is not a non-negative safe integer.
 */
export function countOf(answer: unknown): number {
  return Number.isSafeInteger(answer) && (answer as number) >= 0 ? (answer as number) : refuse()
}

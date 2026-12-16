/**
 * @fileoverview What `publish` stores: the content of an item held to its rules, and its id.
 * @layer utils
 */

import { randomInt } from 'node:crypto'

import type { InboxItemView, InboxTarget } from '../../shared/types/inbox.types'
import { NotificationException } from '../errors/notification-exception'
import { hasEscapedCharacter } from '../utils/audit-escape'
import { nullProto, readName } from '../utils/read-options'

// Read from the module once, when it loads: a host that replaces `crypto.randomInt` later must not
// make ids repeat.
const drawInt = randomInt

const HEX = '0123456789abcdef'

/** Hex characters of the creation time: 48 bits of milliseconds. */
const TIME_LENGTH = 12

/** Hex characters drawn at random: 80 bits. */
const RANDOM_LENGTH = 20

/** What an item type looks like: it is recorded as the `purpose` of the audit entry. */
export const INBOX_ITEM_TYPE = /^[a-z0-9_.-]{1,64}$/

/** The most characters of a title. */
export const MAX_TITLE_LENGTH = 200

/** The most characters of a body. */
export const MAX_BODY_LENGTH = 1000

/** The most characters of a route. */
export const MAX_PATH_LENGTH = 512

/** The content of an item, as `publish` was given it. */
export interface InboxContent {
  type: string
  title: string
  body?: string
  target?: InboxTarget
}

function refuse(field: 'type' | 'title' | 'body' | 'target'): never {
  throw new NotificationException('INBOX_INVALID_ITEM', { field })
}

/**
 * @param now - The creation instant, in epoch milliseconds.
 * @returns An id that sorts after every id of an earlier millisecond.
 */
export function newItemId(now: number): string {
  let id = now.toString(16).padStart(TIME_LENGTH, '0')
  for (let drawn = 0; drawn < RANDOM_LENGTH; drawn += 1) {
    id += HEX[drawInt(0, HEX.length)] as string
  }
  return id
}

/** Plain text of at most `max` characters, with none that breaks or reorders a line. */
function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !hasEscapedCharacter(value)
}

/** An in-app path: one leading `/`, never a URL with a scheme or a host. */
function isPath(value: unknown): value is string {
  return (
    isText(value, MAX_PATH_LENGTH) &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\')
  )
}

function targetOf(value: unknown): InboxTarget {
  if (typeof value !== 'object' || value === null) {
    return refuse('target')
  }
  const kind = readName(value, 'kind')
  if (kind === 'none') {
    return { kind }
  }
  const path = readName(value, 'path')
  return kind === 'route' && isPath(path) ? { kind, path } : refuse('target')
}

/**
 * @param input - The input of `publish`.
 * @returns A copy of the content, each field read once; a field that was not given is absent.
 * @throws NotificationException `INBOX_INVALID_ITEM`, naming the field and never its value.
 */
export function contentOf(input: object): InboxContent {
  const type = readName(input, 'type')
  const title = readName(input, 'title')
  const body = readName(input, 'body')
  const target = readName(input, 'target')
  if (typeof type !== 'string' || !INBOX_ITEM_TYPE.test(type)) {
    return refuse('type')
  }
  if (!isText(title, MAX_TITLE_LENGTH) || title === '') {
    return refuse('title')
  }
  if (body !== undefined && !isText(body, MAX_BODY_LENGTH)) {
    return refuse('body')
  }
  return {
    type,
    title,
    ...(body === undefined ? {} : { body }),
    ...(target === undefined ? {} : { target: targetOf(target) })
  }
}

/**
 * The item as a client sees it, sharing nothing with the one a store is handed.
 *
 * @param id - The item's id.
 * @param content - Its content.
 * @param createdAt - When it was created.
 * @returns The unread item.
 */
export function newView(id: string, content: InboxContent, createdAt: number): InboxItemView {
  const { type, title, body, target } = content
  return nullProto<InboxItemView>({
    id,
    type,
    title,
    ...(body === undefined ? {} : { body }),
    ...(target === undefined ? {} : { target: { ...target } }),
    createdAt,
    readAt: null
  })
}

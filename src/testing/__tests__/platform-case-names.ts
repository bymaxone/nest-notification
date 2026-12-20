/**
 * @fileoverview The names of the reader contract's cases for a reader that can read the platform's
 * own entries, shared by the specs that prove each of them is able to fail.
 * @layer test
 */

/** Case: the platform read returns its own entry and no tenant's, newest first. */
export const PLATFORM_READ = "reads the platform entry and no tenant's, newest first"
/** Case: the platform entry stays out of every tenant list and the cross-tenant read. */
export const PLATFORM_APART =
  'keeps the platform entry out of every tenant list and out of the cross-tenant read'
/** Case: a tenant named like the platform is kept apart from it. */
export const PLATFORM_NAMED = 'keeps a tenant named like the platform apart from it'
/** Case: platform entries page with a cursor, and an empty window answers none. */
export const PLATFORM_PAGES =
  'pages the platform entries with a cursor and answers none for an empty window'
/** Case: a platform read refuses a cursor it never issued, without echoing it. */
export const PLATFORM_CURSOR =
  'refuses a platform read with a cursor it never issued, without echoing it'

/** Case: a reader without `listPlatformEntries` answers a platform entry to no query. */
export const PLATFORM_UNREAD =
  'keeps a platform entry out of every query of a reader that cannot read the platform'

/** Every platform case name, in the order the contract runs them. */
export const PLATFORM_CASE_NAMES = [
  PLATFORM_READ,
  PLATFORM_APART,
  PLATFORM_NAMED,
  PLATFORM_PAGES,
  PLATFORM_CURSOR
] as const

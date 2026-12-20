/**
 * @fileoverview The names of the reader contract's cases for a reader that can read the platform's
 * own entries, shared by the specs that prove each of them is able to fail.
 * @layer test
 */

export const PLATFORM_READ = "reads the platform entry and no tenant's, newest first"
export const PLATFORM_APART =
  'keeps the platform entry out of every tenant list and out of the cross-tenant read'
export const PLATFORM_NAMED = 'keeps a tenant named like the platform apart from it'
export const PLATFORM_PAGES =
  'pages the platform entries with a cursor and answers none for an empty window'
export const PLATFORM_CURSOR =
  'refuses a platform read with a cursor it never issued, without echoing it'

export const PLATFORM_CASE_NAMES = [
  PLATFORM_READ,
  PLATFORM_APART,
  PLATFORM_NAMED,
  PLATFORM_PAGES,
  PLATFORM_CURSOR
] as const

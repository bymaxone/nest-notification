/**
 * @fileoverview Tokens, defaults and the preview policy of the admin subpath.
 * @layer admin
 */

/** Injection token of the resolved admin options. */
export const BYMAX_NOTIFICATION_ADMIN_OPTIONS = Symbol('BYMAX_NOTIFICATION_ADMIN_OPTIONS')

/** The default of every admin option. */
export const ADMIN_DEFAULTS = {
  /** The widest `from`-to-`to` window a delivery list accepts: seven days. */
  maxWindowMs: 604_800_000,
  /** The page size a list answers when the caller gives none. */
  defaultLimit: 50,
  /** The most entries one page holds; never above the reader's own bound. */
  maxLimit: 100,
  /** The largest preview document, in bytes. */
  maxPreviewBytes: 262_144,
  /** How long any one read may take before it is answered `notification.store_unavailable`. */
  timeoutMs: 5_000,
  /** How long one administrator waits between two test sends. */
  testSendCooldownSeconds: 60
} as const

/** The longest cooldown a test send accepts: one hour. */
export const MAX_TEST_SEND_COOLDOWN_SECONDS = 3_600

/** The prefix every test send puts before the subject. */
export const TEST_SUBJECT_PREFIX = '[TEST] '

/**
 * The policy embedded in every preview document and repeated for the response header: no script,
 * frame, object or connection, images only from `data:` and `https:`, no form target, no base.
 */
export const PREVIEW_CONTENT_SECURITY_POLICY =
  "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'"

/** The meta element that keeps a preview from sending a referrer. */
export const PREVIEW_REFERRER_META = '<meta name="referrer" content="no-referrer">'

/** The longest accepted tenant id, in characters. */
export const MAX_TENANT_ID_LENGTH = 128
/** The longest accepted template key, in characters. */
export const MAX_KEY_LENGTH = 128
/** The longest accepted locale tag, in characters. */
export const MAX_LOCALE_LENGTH = 35

/** The most variables one preview accepts. */
export const MAX_PREVIEW_VARIABLES = 50
/** The longest value of one preview variable, in characters. */
export const MAX_PREVIEW_VALUE_LENGTH = 2_000

/** What a template key and a template filter may contain. */
export const KEY_PATTERN = /^[A-Za-z0-9_.-]+$/
/** The shape of a BCP 47 tag: subtags of 1 to 8 letters or digits joined by hyphens. */
export const LOCALE_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/

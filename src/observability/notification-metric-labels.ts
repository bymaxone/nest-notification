/**
 * @fileoverview The closed set the `template` label draws from. A template is a label value only
 * when the host named it in the `templates` option of `NotificationObservabilityModule.register`, so no caller can make a series appear and
 * the number of series is bounded by configuration. The renderer is never asked for its templates.
 * @layer observability
 */

import {
  NOTIFICATION_MAX_LABEL_VALUES,
  NOTIFICATION_NO_TEMPLATE,
  NOTIFICATION_OTHER_LABEL,
  NOTIFICATION_TEMPLATE_LABEL_PATTERN
} from './constants'

/** Injection token of the template keys that are `template` label values. */
export const NOTIFICATION_TEMPLATE_KEYS = Symbol('NOTIFICATION_TEMPLATE_KEYS')

/** The refusal of a template list: the rule it broke, never the value it held. */
const TEMPLATES_RULE =
  'NotificationObservabilityModule: templates must be an array of at most 100 distinct keys, ' +
  'each of 1 to 64 characters from a-z, 0-9, _, . and -, and none of them "none" or "other"'

/**
 * Checks the template keys a host named as the closed set of the `template` label.
 *
 * @param value - What the host passed as `templates`.
 * @returns The keys, in the order given.
 * @throws Error naming the rule, never the value, when `value` is not an array of at most 100
 *   distinct keys of 1 to 64 characters from `a-z 0-9 _ . -`, none of them `none` or `other`.
 */
export function assertTemplateKeys(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new Error(TEMPLATES_RULE)
  }
  // Array.from reads a hole as undefined, which fails the string check below.
  const keys: unknown[] = Array.from(value as unknown[])
  if (
    new Set(keys).size !== keys.length ||
    keys.length > NOTIFICATION_MAX_LABEL_VALUES ||
    !keys.every(
      (key) =>
        typeof key === 'string' &&
        NOTIFICATION_TEMPLATE_LABEL_PATTERN.test(key) &&
        key !== NOTIFICATION_NO_TEMPLATE &&
        key !== NOTIFICATION_OTHER_LABEL
    )
  ) {
    throw new Error(TEMPLATES_RULE)
  }
  return keys as string[]
}

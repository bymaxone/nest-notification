/**
 * @fileoverview Lists the registered templates and renders one for a preview. It calls the template
 * renderer only: no provider, no audit log, no OTP store.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'
import type { IEmailTemplateRenderer, TemplateDescriptor } from '@bymax-one/nest-notification'

import { nullProto } from '../server/utils/read-options'
import type { Deadline } from './admin-deadline'
import type { ResolvedAdminOptions } from './admin-options'
import { buildPreviewDocument } from './admin-preview'
import { assertKey, checkVariables, invalidField, resolveLocale } from './admin-validation'
import { PREVIEW_CONTENT_SECURITY_POLICY } from './admin.constants'
import type {
  AdminPreviewInput,
  AdminTemplate,
  AdminTemplateList,
  TemplatePreview
} from './admin.types'

/** Copies a descriptor into a plain record the caller cannot use to reach the renderer. */
function toTemplate(descriptor: TemplateDescriptor): AdminTemplate {
  return {
    key: descriptor.key,
    locales: [...descriptor.locales],
    name: descriptor.name,
    whenSent: descriptor.whenSent,
    variables: descriptor.variables.map(({ name, sample }) => ({ name, sample })),
    subject: descriptor.subject
  }
}

/** The renderer's templates; `isSupported` is `false` when it cannot list them. */
export async function listTemplates(
  renderer: IEmailTemplateRenderer | null
): Promise<AdminTemplateList> {
  if (renderer === null || typeof renderer.listTemplates !== 'function') {
    return { items: [], isSupported: false }
  }
  return { items: (await renderer.listTemplates()).map(toTemplate), isSupported: true }
}

/** Defines an own, enumerable value; a name such as `__proto__` is data here, not a setter. */
function define(target: object, name: string, value: unknown): void {
  Object.defineProperty(
    target,
    name,
    nullProto({ value, enumerable: true, writable: true, configurable: true })
  )
}

/** Sets `name` on `data` flat, and as a nested path when it has dots, without replacing a value. */
function setVariable(data: object, name: string, value: string): void {
  define(data, name, value)
  const path = name.split('.')
  let cursor: object = data
  for (const part of path.slice(0, -1)) {
    const next: unknown = Reflect.get(cursor, part)
    if (next === undefined) {
      const created = nullProto({})
      define(cursor, part, created)
      cursor = created
    } else if (typeof next === 'object' && next !== null) {
      cursor = next
    } else {
      return
    }
  }
  define(cursor, name.slice(name.lastIndexOf('.') + 1), value)
}

/** The descriptor of `key`, `null` when the renderer lists none for it. */
async function descriptorOf(
  renderer: IEmailTemplateRenderer,
  key: string,
  deadline: Deadline
): Promise<TemplateDescriptor | null> {
  const lister = renderer.listTemplates
  if (typeof lister !== 'function') {
    return null
  }
  const listed = await deadline.step(() => lister.call(renderer))
  return listed.find((candidate) => candidate.key === key) ?? null
}

/** The locale the preview is shown under: the one asked for, else the default when only that one exists. */
async function localeOf(
  renderer: IEmailTemplateRenderer,
  key: string,
  asked: string,
  fallback: string,
  deadline: Deadline
): Promise<string> {
  if (await deadline.step(() => renderer.hasTemplate(key, asked))) {
    return asked
  }
  return (await deadline.step(() => renderer.hasTemplate(key, fallback))) ? fallback : asked
}

/**
 * Renders a template with its samples overridden by the caller's variables.
 * @throws NotificationException `INVALID_QUERY` for a malformed input or a variable the template
 *   does not declare, `TEMPLATE_NOT_FOUND` for an unknown key, `LIMIT_EXCEEDED` for an oversize
 *   document, `TEMPLATE_RENDER_FAILED` when the renderer throws.
 */
export async function previewTemplate(
  renderer: IEmailTemplateRenderer | null,
  input: AdminPreviewInput,
  defaultLocale: string,
  options: ResolvedAdminOptions,
  deadline: Deadline
): Promise<TemplatePreview> {
  if (typeof input !== 'object' || input === null) {
    throw invalidField('input')
  }
  const key = assertKey('key', input.key)
  const locale = resolveLocale(input.locale, defaultLocale)
  const variables = checkVariables(input.variables)
  if (renderer === null) {
    throw new NotificationException('TEMPLATE_NOT_FOUND', { field: 'key' })
  }
  const descriptor = await descriptorOf(renderer, key, deadline)
  const declared = descriptor?.variables ?? null
  assertDeclared(declared, variables)
  const shown = await localeOf(renderer, key, locale, defaultLocale, deadline)
  if (!(await deadline.step(() => renderer.hasTemplate(key, shown)))) {
    throw new NotificationException('TEMPLATE_NOT_FOUND', { field: 'key' })
  }
  const used = variablesShown(declared, variables)
  const data = nullProto<Record<string, unknown>>({})
  for (const [name, value] of used) {
    setVariable(data, name, value)
  }
  const rendered = await deadline.step(() => renderOnce(renderer, key, data, shown))
  const html = buildPreviewDocument(rendered.html, rendered.subject, shown)
  if (Buffer.byteLength(html, 'utf8') > options.maxPreviewBytes) {
    throw new NotificationException('LIMIT_EXCEEDED', {
      field: 'preview',
      max: options.maxPreviewBytes
    })
  }
  return {
    subject: rendered.subject,
    html,
    text: rendered.text ?? null,
    locale: shown,
    usedVariables: [...used.keys()].sort().map((name) => ({ name, value: String(used.get(name)) })),
    contentSecurityPolicy: PREVIEW_CONTENT_SECURITY_POLICY,
    requiredSandbox: ''
  }
}

/** Refuses a caller's variable the template does not declare; a template that declares none is not checked. */
function assertDeclared(
  declared: readonly { readonly name: string }[] | null,
  variables: ReadonlyMap<string, string>
): void {
  if (
    declared !== null &&
    [...variables.keys()].some((name) => !declared.some((v) => v.name === name))
  ) {
    throw invalidField('variables')
  }
}

/** The variables a preview renders with: each declared one (the caller's value, else its sample), then the caller's own. */
function variablesShown(
  declared: readonly { readonly name: string; readonly sample: string }[] | null,
  variables: ReadonlyMap<string, string>
): Map<string, string> {
  const used = new Map<string, string>()
  for (const { name, sample } of declared ?? []) {
    used.set(name, variables.get(name) ?? sample)
  }
  for (const [name, value] of variables) {
    used.set(name, value)
  }
  return used
}

/** One render; a renderer that throws is answered without its message, which may quote a variable. */
async function renderOnce(
  renderer: IEmailTemplateRenderer,
  key: string,
  data: Record<string, unknown>,
  locale: string
): Promise<{ subject: string; html: string; text?: string }> {
  try {
    return await renderer.render(key, data, locale)
  } catch (error) {
    throw new NotificationException('TEMPLATE_RENDER_FAILED', { field: 'key' }, { cause: error })
  }
}

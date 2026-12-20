/**
 * @fileoverview Holds the template reads to a renderer that is called and nothing else: variables
 * reach the renderer flat and nested without a prototype to pollute, samples fill what the caller
 * leaves out, the used variables come back sorted, and a renderer that cannot list is answered as
 * unsupported.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'
import type { IEmailTemplateRenderer } from '@bymax-one/nest-notification'

import { withDeadline } from './admin-deadline'
import { resolveAdminOptions } from './admin-options'
import type { ResolvedAdminOptions } from './admin-options'
import { listTemplates, previewTemplate } from './admin-templates'

let OPTIONS: ResolvedAdminOptions

beforeAll(() => {
  OPTIONS = resolveAdminOptions()
})

interface Call {
  key: string
  data: Record<string, unknown>
  locale: string
}

/** A renderer that records what it was asked to render. */
function recorder(
  descriptors: Array<{ name: string; sample: string }> | null,
  calls: Call[] = []
): IEmailTemplateRenderer {
  const renderer: IEmailTemplateRenderer = {
    name: 'fake',
    hasTemplate: async (key, locale) => key === 'known' && ['en', 'de'].includes(locale),
    render: async (key, data, locale) => {
      calls.push({ key, data: data as Record<string, unknown>, locale })
      return { subject: 'S', html: '<p>H</p>' }
    },
    ...(descriptors === null
      ? {}
      : {
          listTemplates: async () => [
            {
              key: 'known',
              locales: ['en'],
              name: 'Known',
              whenSent: null,
              variables: descriptors,
              subject: 'S'
            }
          ]
        })
  }
  return renderer
}

const preview = (
  renderer: IEmailTemplateRenderer | null,
  input: Parameters<typeof previewTemplate>[1]
): ReturnType<typeof previewTemplate> =>
  withDeadline(
    1000,
    (deadline) => previewTemplate(renderer, input, 'en', OPTIONS, deadline),
    'delivery_log'
  )

const previewWith = (
  options: ResolvedAdminOptions,
  renderer: IEmailTemplateRenderer | null,
  input: Parameters<typeof previewTemplate>[1]
): ReturnType<typeof previewTemplate> =>
  withDeadline(
    1000,
    (deadline) => previewTemplate(renderer, input, 'en', options, deadline),
    'delivery_log'
  )

/** The code, details and cause of the refusal an attempt raises. */
async function refusalOf(
  attempt: Promise<unknown>
): Promise<{ code: string; details: unknown; cause: unknown }> {
  try {
    await attempt
  } catch (error) {
    const raised = error as NotificationException
    expect(raised).toBeInstanceOf(NotificationException)
    return {
      code: raised.code,
      details: (raised.getResponse() as { error: { details: unknown } }).error.details,
      cause: raised.cause
    }
  }
  throw new Error('no refusal was raised')
}

/** The own data descriptor of `name` on `holder`, whole. */
function descriptorOf(holder: unknown, name: string): PropertyDescriptor | undefined {
  return Object.getOwnPropertyDescriptor(holder, name)
}

const DATA_FLAGS = { enumerable: true, writable: true, configurable: true }

describe('listTemplates', () => {
  it('should answer unsupported for no renderer and for one that cannot list', async () => {
    expect(await listTemplates(null)).toEqual({ items: [], isSupported: false })
    expect(await listTemplates(recorder(null))).toEqual({ items: [], isSupported: false })
  })

  it('should copy the descriptors so a caller cannot reach the renderer through them', async () => {
    const renderer = recorder([{ name: 'a', sample: 'x' }])

    const { items } = await listTemplates(renderer)
    const [first] = items

    expect(first).toEqual({
      key: 'known',
      locales: ['en'],
      name: 'Known',
      whenSent: null,
      variables: [{ name: 'a', sample: 'x' }],
      subject: 'S'
    })
    expect(first?.variables).not.toBe((await listTemplates(renderer)).items[0]?.variables)
  })
})

describe('previewTemplate', () => {
  it('should hand the renderer flat and nested data built from the samples and the caller', async () => {
    const calls: Call[] = []
    const renderer = recorder(
      [
        { name: 'user.name', sample: 'Sample' },
        { name: 'user.email', sample: 'sample@x.com' },
        { name: 'code', sample: '123456' }
      ],
      calls
    )

    const result = await preview(renderer, { key: 'known', variables: { 'user.name': 'Jane' } })

    expect(calls).toHaveLength(1)
    expect(Object.getPrototypeOf(calls[0]?.data)).toBeNull()
    expect({ ...calls[0]?.data }).toMatchObject({
      'user.name': 'Jane',
      'user.email': 'sample@x.com',
      code: '123456'
    })
    expect({ ...(calls[0]?.data.user as object) }).toEqual({
      name: 'Jane',
      email: 'sample@x.com'
    })
    expect(result.usedVariables).toEqual([
      { name: 'code', value: '123456' },
      { name: 'user.email', value: 'sample@x.com' },
      { name: 'user.name', value: 'Jane' }
    ])
  })

  it('should leave a flat value alone when a nested path runs through it', async () => {
    const calls: Call[] = []
    const renderer = recorder(
      [
        { name: 'user', sample: 'flat' },
        { name: 'user.name', sample: 'n' }
      ],
      calls
    )

    await preview(renderer, { key: 'known' })

    expect(calls[0]?.data.user).toBe('flat')
    expect(calls[0]?.data['user.name']).toBe('n')
  })

  it.each(['__proto__.polluted', 'constructor.prototype.polluted', '__proto__'])(
    'should treat %s as data and pollute nothing',
    async (name) => {
      const calls: Call[] = []
      const renderer = recorder(null, calls)

      await preview(renderer, { key: 'known', variables: { [name]: 'x' } })

      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
      expect(Object.prototype).not.toHaveProperty('polluted')
      expect(Object.getPrototypeOf(calls[0]?.data)).toBeNull()
    }
  )

  it('should accept any valid name when the renderer lists no descriptors', async () => {
    const calls: Call[] = []

    const result = await preview(recorder(null, calls), { key: 'known', variables: { any: 'v' } })

    expect(result.usedVariables).toEqual([{ name: 'any', value: 'v' }])
    expect(calls[0]?.data.any).toBe('v')
  })

  it('should accept any valid name when the renderer lists templates but not this key', async () => {
    const calls: Call[] = []
    const base = recorder([{ name: 'listed', sample: 's' }], calls)
    const renderer: IEmailTemplateRenderer = {
      ...base,
      hasTemplate: async () => true,
      listTemplates: async () => [
        {
          key: 'other',
          locales: ['en'],
          name: 'Other',
          whenSent: null,
          variables: [],
          subject: 'S'
        }
      ]
    }

    const result = await preview(renderer, { key: 'known', variables: { any: 'v' } })

    expect(result.usedVariables).toEqual([{ name: 'any', value: 'v' }])
    expect(calls[0]?.data.any).toBe('v')
  })

  it('should answer the asked locale, the default, or the asked one when neither has it', async () => {
    const renderer = recorder([])

    expect((await preview(renderer, { key: 'known', locale: 'de' })).locale).toBe('de')
    expect((await preview(renderer, { key: 'known', locale: 'fr' })).locale).toBe('en')
  })

  it('should answer template_not_found when the key has none in any locale', async () => {
    await expect(preview(recorder([]), { key: 'unknown' })).rejects.toMatchObject({
      code: 'notification.template_not_found'
    })
  })

  it('should answer text as null when the template has none', async () => {
    expect((await preview(recorder([]), { key: 'known' })).text).toBeNull()
  })

  it('should stop before rendering when the deadline has passed', async () => {
    jest.useFakeTimers()
    try {
      const calls: Call[] = []
      const slow: IEmailTemplateRenderer = {
        ...recorder([], calls),
        hasTemplate: () => new Promise((resolve) => setTimeout(() => resolve(true), 200))
      }
      const outcome = withDeadline(
        100,
        (deadline) => previewTemplate(slow, { key: 'known' }, 'en', OPTIONS, deadline),
        'delivery_log'
      ).catch((error: unknown) => error)

      await jest.advanceTimersByTimeAsync(300)

      expect((await outcome) as { code: string }).toMatchObject({
        code: 'notification.store_unavailable'
      })
      expect(calls).toHaveLength(0)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('previewTemplate data handed to the renderer', () => {
  it('should define every level as an own, enumerable, writable, configurable data property', async () => {
    const calls: Call[] = []
    const renderer = recorder(
      [
        { name: 'code', sample: '1' },
        { name: 'a.b.c', sample: 'deep' }
      ],
      calls
    )

    await preview(renderer, { key: 'known' })

    const data = calls[0]?.data
    expect(descriptorOf(data, 'code')).toEqual({ value: '1', ...DATA_FLAGS })
    expect(descriptorOf(data, 'a.b.c')).toEqual({ value: 'deep', ...DATA_FLAGS })
    const outer = descriptorOf(data, 'a')
    expect(outer).toMatchObject(DATA_FLAGS)
    const middle = descriptorOf(outer?.value, 'b')
    expect(middle).toMatchObject(DATA_FLAGS)
    expect(descriptorOf(middle?.value, 'c')).toEqual({ value: 'deep', ...DATA_FLAGS })
    expect(Object.getPrototypeOf(outer?.value)).toBeNull()
    expect(Object.getPrototypeOf(middle?.value)).toBeNull()
  })

  it('should put a path of three parts under its first two parts and nowhere else', async () => {
    const calls: Call[] = []
    const renderer = recorder([{ name: 'a.b.c', sample: 'deep' }], calls)

    await preview(renderer, { key: 'known' })

    const data = calls[0]?.data as { a: { b: { c: string } } }
    expect(Object.keys(calls[0]?.data ?? {})).toEqual(['a.b.c', 'a'])
    expect(Object.keys(data.a)).toEqual(['b'])
    expect(Object.keys(data.a.b)).toEqual(['c'])
    expect(data.a.b.c).toBe('deep')
  })

  it('should add nothing at the top when a nested path runs through a flat value', async () => {
    const calls: Call[] = []
    const renderer = recorder(
      [
        { name: 'user', sample: 'flat' },
        { name: 'user.name', sample: 'n' },
        { name: 'user.name.first', sample: 'f' }
      ],
      calls
    )

    await preview(renderer, { key: 'known' })

    expect(Object.keys(calls[0]?.data ?? {})).toEqual(['user', 'user.name', 'user.name.first'])
    expect(calls[0]?.data.user).toBe('flat')
  })
})

describe('previewTemplate answers', () => {
  const listing = (
    key: string,
    variables: Array<{ name: string; sample: string }>
  ): {
    key: string
    locales: string[]
    name: string
    whenSent: null
    variables: Array<{ name: string; sample: string }>
    subject: string
  } => ({ key, locales: ['en'], name: key, whenSent: null, variables, subject: 'S' })

  it('should read the variables of the template asked for, not of the first one listed', async () => {
    const renderer: IEmailTemplateRenderer = {
      ...recorder(null),
      listTemplates: async () => [
        listing('other', [{ name: 'x', sample: 'ox' }]),
        listing('known', [{ name: 'y', sample: 'ky' }])
      ]
    }

    const result = await preview(renderer, { key: 'known' })

    expect(result.usedVariables).toEqual([{ name: 'y', value: 'ky' }])
    expect(await refusalOf(preview(renderer, { key: 'known', variables: { x: '1' } }))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'variables' },
      cause: undefined
    })
  })

  it.each([
    ['a string', 'x'],
    ['null', null]
  ])('should refuse %s as the input, naming input', async (_name, input) => {
    expect(await refusalOf(preview(recorder([]), input as never))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'input' },
      cause: undefined
    })
  })

  it('should refuse a bad key naming key', async () => {
    expect(await refusalOf(preview(recorder([]), { key: '' }))).toEqual({
      code: 'notification.invalid_query',
      details: { field: 'key' },
      cause: undefined
    })
  })

  it('should answer template_not_found naming key without a renderer and for an unknown key', async () => {
    const expected = {
      code: 'notification.template_not_found',
      details: { field: 'key' },
      cause: undefined
    }

    expect(await refusalOf(preview(null, { key: 'known' }))).toEqual(expected)
    expect(await refusalOf(preview(recorder([]), { key: 'unknown' }))).toEqual(expected)
  })

  it('should answer 404 for a key the renderer has no template for', async () => {
    const error = await preview(recorder([]), { key: 'unknown' }).catch((raised: unknown) => raised)

    expect((error as NotificationException).getStatus()).toBe(404)
  })

  it('should answer 500 when no renderer is wired, which is the host wiring and not the caller', async () => {
    const error = await preview(null, { key: 'known' }).catch((raised: unknown) => raised)

    expect((error as NotificationException).code).toBe('notification.template_not_found')
    expect((error as NotificationException).getStatus()).toBe(500)
  })

  it('should answer template_render_failed naming key, with the renderer error on cause', async () => {
    const original = new Error('boom with secret')
    const renderer: IEmailTemplateRenderer = {
      ...recorder([]),
      render: async () => {
        throw original
      }
    }

    expect(await refusalOf(preview(renderer, { key: 'known' }))).toEqual({
      code: 'notification.template_render_failed',
      details: { field: 'key' },
      cause: original
    })
  })

  it('should accept a document of exactly maxPreviewBytes and refuse one byte more', async () => {
    const size = Buffer.byteLength((await preview(recorder([]), { key: 'known' })).html, 'utf8')

    const exact = await previewWith(resolveAdminOptions({ maxPreviewBytes: size }), recorder([]), {
      key: 'known'
    })
    expect(Buffer.byteLength(exact.html, 'utf8')).toBe(size)
    expect(
      await refusalOf(
        previewWith(resolveAdminOptions({ maxPreviewBytes: size - 1 }), recorder([]), {
          key: 'known'
        })
      )
    ).toEqual({
      code: 'notification.limit_exceeded',
      details: { field: 'preview', max: size - 1 },
      cause: undefined
    })
  })

  it.each([
    ['ascending', { a: '1', b: '2', c: '3' }],
    ['descending', { c: '3', b: '2', a: '1' }],
    ['shuffled', { b: '2', c: '3', a: '1' }],
    ['shuffled again', { c: '3', a: '1', b: '2' }]
  ])(
    'should list the used variables by name whatever the order given: %s',
    async (_name, given) => {
      const result = await preview(recorder(null), { key: 'known', variables: given })

      expect(result.usedVariables.map((used) => used.name)).toEqual(['a', 'b', 'c'])
    }
  )
})

describe('previewTemplate with a deadline that passes between steps', () => {
  const slow = <T>(value: T): Promise<T> =>
    new Promise((resolve) => setTimeout(() => resolve(value), 200))

  const late = async (renderer: IEmailTemplateRenderer): Promise<unknown> => {
    const outcome = withDeadline(
      100,
      (deadline) => previewTemplate(renderer, { key: 'known' }, 'en', OPTIONS, deadline),
      'delivery_log'
    ).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(2000)
    return outcome
  }

  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('should not look for the locale once the listing came back late', async () => {
    const hasTemplate = jest.fn(async () => true)
    const base = recorder([])
    const renderer: IEmailTemplateRenderer = {
      ...base,
      hasTemplate,
      listTemplates: async () => slow(await (base.listTemplates?.() ?? Promise.resolve([])))
    }

    expect(await late(renderer)).toBeInstanceOf(NotificationException)
    expect(hasTemplate).not.toHaveBeenCalled()
  })

  it('should not confirm the template or render once the locale answer came back late', async () => {
    const calls: Call[] = []
    const hasTemplate = jest.fn(() => slow(true))
    const renderer: IEmailTemplateRenderer = { ...recorder([], calls), hasTemplate }

    expect(await late(renderer)).toBeInstanceOf(NotificationException)
    expect(hasTemplate).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(0)
  })

  it('should not ask for the fallback locale once the first lookup came back late', async () => {
    const hasTemplate = jest.fn(() => slow(false))
    const calls: Call[] = []
    const renderer: IEmailTemplateRenderer = { ...recorder([], calls), hasTemplate }

    expect(await late(renderer)).toBeInstanceOf(NotificationException)
    expect(hasTemplate).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(0)
  })

  it('should not render once the confirming lookup came back late', async () => {
    let lookups = 0
    const calls: Call[] = []
    const hasTemplate = jest.fn(() => {
      lookups += 1
      return lookups === 1 ? Promise.resolve(true) : slow(true)
    })
    const renderer: IEmailTemplateRenderer = { ...recorder([], calls), hasTemplate }

    expect(await late(renderer)).toBeInstanceOf(NotificationException)
    expect(hasTemplate).toHaveBeenCalledTimes(2)
    expect(calls).toHaveLength(0)
  })

  it('should not read the rendered document once the render came back late', async () => {
    let reads = 0
    const renderer: IEmailTemplateRenderer = {
      ...recorder([]),
      render: () =>
        slow({
          subject: 'S',
          get html(): string {
            reads += 1
            return '<p>H</p>'
          }
        })
    }

    expect(await late(renderer)).toBeInstanceOf(NotificationException)
    expect(reads).toBe(0)
  })
})

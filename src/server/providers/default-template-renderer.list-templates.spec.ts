/**
 * @fileoverview Holds DefaultTemplateRenderer.listTemplates and the template `meta` it reads to its
 * contract: one descriptor per template key with its locales, a malformed `meta` refused when the
 * renderer is built, and rendering left unaffected by `meta`.
 * @layer infrastructure
 */

import { DefaultTemplateRenderer, type TemplateDefinition } from './default-template-renderer'

const make = (templates: Record<string, unknown>): DefaultTemplateRenderer =>
  new DefaultTemplateRenderer({ templates: templates as Record<string, TemplateDefinition> })

/** The list with its middle entry removed, leaving a hole. */
const withHole = (list: unknown[]): unknown[] => {
  Reflect.deleteProperty(list, 1)
  return list
}

describe('DefaultTemplateRenderer.listTemplates', () => {
  it('describes a template from the metadata it declared', async () => {
    const renderer = make({
      'welcome::en': {
        subject: 'Welcome {{name}}',
        html: '<p>{{name}}</p>',
        meta: {
          name: 'Welcome',
          whenSent: 'After sign-up.',
          variables: [{ name: 'name', sample: 'Jane' }]
        }
      }
    })

    expect(await renderer.listTemplates()).toEqual([
      {
        key: 'welcome',
        locales: ['en'],
        name: 'Welcome',
        whenSent: 'After sign-up.',
        variables: [{ name: 'name', sample: 'Jane' }],
        subject: 'Welcome {{name}}'
      }
    ])
  })

  it('derives the variable names from the placeholders when none were declared', async () => {
    const renderer = make({
      'invoice::en': {
        subject: 'Invoice {{ number }}',
        html: '<p>{{customer.name}} owes {{amount}} on invoice {{number}}</p>',
        text: 'Pay {{amount}} by {{due}}'
      }
    })

    const [descriptor] = await renderer.listTemplates()

    expect(descriptor).toEqual({
      key: 'invoice',
      locales: ['en'],
      name: 'invoice',
      whenSent: null,
      variables: [
        { name: 'number', sample: '' },
        { name: 'customer.name', sample: '' },
        { name: 'amount', sample: '' },
        { name: 'due', sample: '' }
      ],
      subject: 'Invoice {{ number }}'
    })
  })

  it('keeps a declared empty variable list instead of deriving one', async () => {
    const renderer = make({
      'a::en': { subject: 'S {{x}}', html: '<p>h</p>', meta: { variables: [] } }
    })

    const [descriptor] = await renderer.listTemplates()

    expect(descriptor?.variables).toEqual([])
  })

  it('lists a template once for all its locales, described from the first registered', async () => {
    const renderer = make({
      'otp::pt-BR': { subject: 'Codigo', html: '<p>c</p>', meta: { name: 'Codigo' } },
      'other::en': { subject: 'O', html: '<p>o</p>' },
      'otp::en': { subject: 'Code', html: '<p>c</p>', meta: { name: 'Code' } }
    })

    const descriptors = await renderer.listTemplates()

    expect(descriptors.map((d) => [d.key, d.locales, d.name, d.subject])).toEqual([
      ['otp', ['pt-BR', 'en'], 'Codigo', 'Codigo'],
      ['other', ['en'], 'other', 'O']
    ])
  })

  it('splits a registry key at its last separator', async () => {
    const renderer = make({ 'a::b::en': { subject: 'S', html: '<p>h</p>' } })

    const [descriptor] = await renderer.listTemplates()

    expect(descriptor).toMatchObject({ key: 'a::b', locales: ['en'] })
  })

  it('answers an empty list when nothing is registered', async () => {
    expect(await new DefaultTemplateRenderer().listTemplates()).toEqual([])
  })

  it('does not change what a template renders', async () => {
    const renderer = make({
      'a::en': {
        subject: 'S {{x}}',
        html: '<p>{{x}}</p>',
        meta: { name: 'A', variables: [{ name: 'x', sample: 'sample' }] }
      }
    })

    expect(await renderer.render('a', { x: 'real' }, 'en')).toEqual({
      subject: 'S real',
      html: '<p>real</p>'
    })
  })

  it.each([
    ['a meta that is not an object', 'text'],
    ['a name that is not a string', { name: 7 }],
    ['a whenSent that is not a string', { whenSent: [] }],
    ['variables that are not a list', { variables: 'x' }],
    ['a variable that is not an object', { variables: ['x'] }],
    ['a variable without a sample', { variables: [{ name: 'x' }] }],
    ['a variable without a name', { variables: [{ sample: 'x' }] }],
    ['a variable whose sample is not a string', { variables: [{ name: 'x', sample: 1 }] }],
    ['a null meta', null],
    ['a list that is only a hole', { variables: new Array<unknown>(1) }],
    [
      'a list with a hole after a variable',
      {
        variables: withHole([
          { name: 'x', sample: 's' },
          { name: 'z', sample: 'u' },
          { name: 'y', sample: 't' }
        ])
      }
    ]
  ])('refuses %s at construction', (_label, meta) => {
    expect(() => make({ 'a::en': { subject: 'S', html: 'h', meta } })).toThrow(
      'Invalid template "a::en"'
    )
  })

  it('does not take a key planted on the realm root for the host’s metadata', async () => {
    const planted = Object.getOwnPropertyDescriptor(Object.prototype, 'whenSent')
    Object.defineProperty(Object.prototype, 'whenSent', {
      value: 'planted',
      configurable: true,
      writable: true
    })
    try {
      const renderer = make({
        'a::en': {
          subject: 'S',
          html: 'h',
          meta: { name: 'A', variables: [{ name: 'x', sample: 's' }] }
        }
      })
      const [descriptor] = await renderer.listTemplates()
      expect(descriptor?.whenSent).toBeNull()
    } finally {
      if (planted === undefined) {
        Reflect.deleteProperty(Object.prototype, 'whenSent')
      } else {
        Object.defineProperty(Object.prototype, 'whenSent', planted)
      }
    }
  })
})

describe('DefaultTemplateRenderer.listTemplates — a registry key without a locale', () => {
  it('lists it under the whole key with an empty locale', async () => {
    const renderer = make({ plain: { subject: 'S', html: '<p>h</p>' } })

    const [descriptor] = await renderer.listTemplates()

    expect(descriptor).toMatchObject({ key: 'plain', locales: [''] })
  })
})

describe('DefaultTemplateRenderer.listTemplates — a key that starts with the separator', () => {
  it('lists it with an empty name and the locale after the separator', async () => {
    const renderer = make({ '::en': { subject: 'S', html: '<p>h</p>' } })

    const [descriptor] = await renderer.listTemplates()

    expect(descriptor).toMatchObject({ key: '', locales: ['en'] })
  })
})

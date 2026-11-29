/**
 * Pins how `package.json` declares `@types/react`: the declarations of the `./react` subpath import
 * from `react`, so the types are an optional peer, bounded to the same major as the `react` peer.
 * npm refuses to install the package beside an `@types/react` outside the range, including for
 * consumers who never import the subpath.
 *
 * Layer: repository tooling, tests.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

interface Manifest {
  readonly peerDependencies: Record<string, string>
  readonly peerDependenciesMeta: Record<string, { readonly optional?: boolean }>
}

const manifest = JSON.parse(
  readFileSync(resolve(__dirname, '..', 'package.json'), 'utf8')
) as Manifest

describe('the @types/react peer', () => {
  // The types describe the runtime, so they take the major the `react` peer takes.
  it('should accept the React major the react peer accepts', () => {
    expect(manifest.peerDependencies['@types/react']).toBe('^19.0.0')
    expect(manifest.peerDependencies['react']).toMatch(/^\^19(\.0)*$/)
  })

  // A consumer of the server entry has no React, so nothing may be installed for them.
  it('should be optional', () => {
    expect(manifest.peerDependenciesMeta['@types/react']).toEqual({ optional: true })
  })
})

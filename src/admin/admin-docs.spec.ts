/**
 * @fileoverview Holds every top-level export of the admin subpath, and of the shared transport
 * verification it reads, to a doc comment of its own: a comment above a neighbour does not
 * document the export under it, and the compiler reads the attachment, so a group line over
 * several constants fails here and not in a review.
 * @layer docs
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'

const SRC = join(__dirname, '..')
const ADMIN = readdirSync(__dirname)
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && name !== 'index.ts')
  .map((name) => join('admin', name))
const FILES = [...ADMIN, join('server', 'utils', 'transport-verification.ts')]

/** Whether the statement carries `export`, as a modifier on the declaration itself. */
function isExported(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
}

/** The names a top-level statement exports; a re-export and an `export {}` list name none. */
function exportedNames(statement: ts.Statement): string[] {
  if (!isExported(statement)) {
    return []
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((declaration) => declaration.name.getText())
  }
  const named = statement as ts.Statement & { name?: ts.Node }
  return named.name === undefined ? [] : [named.name.getText()]
}

/** The exports of `file` that have no doc comment attached to their own statement. */
function undocumented(file: string): string[] {
  const text = readFileSync(join(SRC, file), 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  return source.statements
    .filter((statement) => ts.getJSDocCommentsAndTags(statement).length === 0)
    .flatMap(exportedNames)
}

describe('the doc comment of every admin export', () => {
  it.each(FILES)('should leave no export of %s without its own', (file) => {
    expect(undocumented(file)).toEqual([])
  })

  it('should find an export that only a neighbour documents', () => {
    const source = ts.createSourceFile(
      'x.ts',
      '/** Both. */\nexport const A = 1\nexport const B = 2\n',
      ts.ScriptTarget.Latest,
      true
    )
    const bare = source.statements.filter(
      (statement) => ts.getJSDocCommentsAndTags(statement).length === 0
    )

    expect(bare.flatMap(exportedNames)).toEqual(['B'])
  })

  it('should read the files the admin subpath is made of', () => {
    expect(ADMIN.length).toBeGreaterThanOrEqual(11)
  })
})

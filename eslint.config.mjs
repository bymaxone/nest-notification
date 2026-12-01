import js from '@eslint/js'
import tsPlugin from '@typescript-eslint/eslint-plugin'
import tsParser from '@typescript-eslint/parser'
import prettierConfig from 'eslint-config-prettier'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import { createNodeResolver, importX } from 'eslint-plugin-import-x'
import prettier from 'eslint-plugin-prettier'
import security from 'eslint-plugin-security'
import globals from 'globals'

const CRYPTO_IMPORT_GUARD = [
  'error',
  {
    paths: [
      { name: 'crypto', message: "Use 'node:crypto' with the node: prefix instead." },
      { name: 'bcrypt', message: 'Use node:crypto scrypt instead.' },
      { name: 'argon2', message: 'Use node:crypto scrypt instead.' },
      { name: 'uuid', message: 'Use crypto.randomUUID() from node:crypto instead.' },
      { name: 'nanoid', message: 'Use crypto.randomBytes() from node:crypto instead.' },
      { name: 'crypto-js', message: 'Use node:crypto instead.' }
    ]
  }
]

export default [
  // Global ignores — only build artifacts and coverage, NOT config files
  {
    ignores: ['node_modules/**', 'dist/**', 'coverage/**', 'reports/**', '.stryker-tmp/**']
  },

  // Base recommended config
  js.configs.recommended,

  // TypeScript production files (NestJS server + zero-dep shared + React hooks)
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: ['**/*.spec.ts', '**/*.spec.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        ...globals.node
      }
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      'import-x': importX,
      prettier,
      security
    },
    settings: {
      // The resolver decides WHERE a specifier points; this mapping decides what
      // the resolved file exports. Without it the dependency parser skips every
      // extension it cannot map — on a TypeScript project, all of them — and the
      // graph rules below traverse nothing while still reporting as active.
      'import-x/parsers': {
        '@typescript-eslint/parser': ['.ts', '.tsx']
      },
      'import-x/resolver-next': [
        createTypeScriptImportResolver({
          alwaysTryTypes: true,
          project: './tsconfig.json'
        }),
        createNodeResolver({
          extensions: ['.js', '.ts', '.tsx']
        })
      ]
    },
    rules: {
      // TypeScript — strict (zero `any`; explicit return types on exports)
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-function-return-type': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          prefer: 'type-imports',
          fixStyle: 'separate-type-imports'
        }
      ],
      '@typescript-eslint/no-empty-function': 'warn',

      // Code quality
      'prefer-const': 'error',
      'no-var': 'error',
      'no-empty': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],

      // Security — block dynamic code evaluation
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',

      // Security — ban bare 'crypto' and external crypto/id packages (node:crypto only).
      'no-restricted-imports': CRYPTO_IMPORT_GUARD,

      // Security plugin rules
      'security/detect-object-injection': 'warn',
      'security/detect-non-literal-regexp': 'warn',
      'security/detect-possible-timing-attacks': 'error',

      // Import ordering — node: → external → internal → parent/sibling
      'import-x/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling'], 'index'],
          pathGroups: [
            {
              pattern: 'node:*',
              group: 'builtin',
              position: 'before'
            }
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true
          }
        }
      ],
      'import-x/no-cycle': 'error',
      'import-x/no-self-import': 'error',

      // Prettier — reads from .prettierrc (no inline options to avoid conflicts)
      'prettier/prettier': 'warn'
    }
  },

  // The SMTP adapter scrubs a transport error before it publishes anything: the
  // raw message carries the connection credentials, the caller's declared secrets
  // and, from a policy relay that quotes what it rejected, the message body. Its
  // re-throw therefore carries the SCRUBBED text, and attaching the caught error
  // as `cause` would put the raw one back on the chain — reintroducing exactly
  // what the scrub removes. Configured off here, with the reason, rather than
  // silenced per call site.
  {
    files: ['src/server/providers/smtp-email.provider.ts'],
    rules: {
      'preserve-caught-error': 'off'
    }
  },

  // Node.js scripts — plain ESM, no TypeScript parser needed
  {
    files: ['scripts/**/*.mjs', 'scripts/**/*.js', 'scripts/**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node
      }
    },
    plugins: {
      security
    },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'security/detect-object-injection': 'warn'
    }
  },

  // Config files (tsup.config.ts, jest.config.ts, etc.) — TS parser, no project
  {
    files: ['*.config.ts', '*.config.mjs', '*.config.js'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        ...globals.node
      }
    },
    plugins: {
      security
    },
    rules: {
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': CRYPTO_IMPORT_GUARD,
      'security/detect-object-injection': 'warn'
    }
  },

  // Test files — Jest + Node globals, relaxed rules. The e2e suites end in
  // `-spec.ts` (not `.spec.ts`) and the type tests in `.test-d.ts`, so both need
  // their own pattern: a file matched by no config block is skipped silently.
  {
    files: ['**/*.spec.ts', '**/*.test.ts', '**/*.spec.tsx', '**/*.e2e-spec.ts', '**/*.test-d.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module'
      },
      globals: {
        ...globals.jest,
        ...globals.node
      }
    },
    plugins: {
      '@typescript-eslint': tsPlugin
    },
    rules: {
      // A test holds the same zero-`any` line as the code it tests, and a leftover
      // variable or console line is as much noise in a spec as in the library.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ],
      'no-console': ['error', { allow: ['warn', 'error'] }],
      'no-unused-vars': 'off',
      'no-undef': 'off'
    }
  },

  // Prettier disables conflicting formatting rules (must be last)
  prettierConfig
]

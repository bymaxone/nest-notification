import type { Config } from 'jest'

import manifest from './package.json' with { type: 'json' }

/**
 * Aggregated Jest configuration for unit + E2E coverage.
 *
 * Discovers both the unit specs in `src/` and the E2E specs in `test/e2e/` in a
 * single run, and instruments every source file under `src/` regardless of which
 * suite touched it. Lines covered exclusively by E2E tests count toward the 100%
 * threshold, and vice-versa. Used by the release-time `pnpm test:cov:all` gate.
 */
const config: Config = {
  preset: 'ts-jest',
  // What the build writes into the sources, as `tsup.config.ts` does.
  globals: { __PACKAGE_VERSION__: manifest.version },
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: [
    '<rootDir>/src/**/*.spec.ts',
    '<rootDir>/src/**/*.spec.tsx',
    '<rootDir>/test/e2e/**/*.e2e-spec.ts'
  ],
  // This config scans the whole project (rootDir '.'), so exclude build output
  // and Stryker sandboxes: both hold copies of `src/` sharing this package's
  // Haste module name, which otherwise crashes jest-haste-map on the alias.
  modulePathIgnorePatterns: ['<rootDir>/dist/', '<rootDir>/.stryker-tmp/'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json'],
  moduleNameMapper: {
    '^@bymax-one/nest-notification$': '<rootDir>/src/server/index.ts',
    '^@bymax-one/nest-notification/shared$': '<rootDir>/src/shared/index.ts',
    '^@bymax-one/nest-notification/react$': '<rootDir>/src/react/index.ts'
  },
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.e2e.json'
      }
    ]
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/**/*.test.ts',
    '!src/**/__tests__/**',
    '!src/**/index.ts',
    '!src/**/*.d.ts'
  ],
  coverageReporters: ['text', 'lcov', 'clover'],
  coverageThreshold: {
    global: {
      branches: 100,
      functions: 100,
      lines: 100,
      statements: 100
    }
  },
  testTimeout: 30_000,
  maxWorkers: '50%',
  clearMocks: true,
  restoreMocks: true,
  passWithNoTests: false
}

export default config

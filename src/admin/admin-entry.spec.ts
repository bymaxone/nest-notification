/**
 * @fileoverview The admin entry's boundaries: what it exports for a host to wire against, that a
 * host which does not wire the admin module has none of it to resolve, and that the main entry
 * never reaches it.
 * @layer admin
 */

import { join } from 'node:path'

import { Test } from '@nestjs/testing'
import ts from 'typescript'

import { BymaxNotificationModule, InMemoryOtpStorage } from '@bymax-one/nest-notification'

import { BYMAX_NOTIFICATION_ADMIN_OPTIONS as OWN_TOKEN } from './admin.constants'
import * as entry from './index'

const ROOT = join(__dirname, '..', '..')

describe('the admin entry', () => {
  it('should export the options token a host overrides or reads', () => {
    expect(entry.BYMAX_NOTIFICATION_ADMIN_OPTIONS).toBe(OWN_TOKEN)
    expect(typeof entry.BYMAX_NOTIFICATION_ADMIN_OPTIONS).toBe('symbol')
  })

  it('should leave the admin services unresolvable for a host that does not wire the module', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxNotificationModule.forRoot({
          otp: { storage: new InMemoryOtpStorage(), resendCooldownSeconds: 0 }
        })
      ]
    }).compile()

    expect(() => moduleRef.get(entry.NotificationAdminService, { strict: false })).toThrow()
    expect(() => moduleRef.get(entry.BYMAX_NOTIFICATION_ADMIN_OPTIONS, { strict: false })).toThrow()
    await moduleRef.close()
  })

  it('should not be reachable from the main entry', () => {
    const config = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile)
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT)
    const program = ts.createProgram([join(ROOT, 'src', 'server', 'index.ts')], parsed.options)
    const reached = program
      .getSourceFiles()
      .map((file) => file.fileName)
      .filter((name) => name.startsWith(ROOT) && !name.includes('node_modules'))

    expect(reached.length).toBeGreaterThan(10)
    expect(reached.filter((name) => name.includes(`${join(ROOT, 'src', 'admin')}/`))).toEqual([])
  })
})

/**
 * @fileoverview Scenarios of the push adapters in which one worker of a batch fails while the one
 * before it is still waiting for its answer, run by `scenariosForSuite` of `real-process.fixture` in a
 * child process whose own `process` reports what ends unhandled. Each resolves with how the send
 * ended; none uses the test runner.
 * @layer test
 */

import { generateKeyPairSync } from 'node:crypto'

import { Logger } from '@nestjs/common'

import { GOOGLE_TOKEN_URL } from '../fcm-push.client'
import { FcmPushProvider } from '../fcm-push.provider'
import { OTHER, THIRD, TOKEN, answer, base, fake, providerOn } from './apns-server.fixture'
import type { Seen } from './apns-server.fixture'

Logger.overrideLogger(false)

/** Resolves after `ms`. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Makes recording the delivery to `device` throw. Installed once a request is out, past the checks of
 * the realm made before it.
 */
function breakRecordingOf(device: string): () => void {
  const real = Object.getOwnPropertyDescriptor(Map.prototype, 'set') as PropertyDescriptor
  const set = real.value as Map<unknown, unknown>['set']
  Object.defineProperty(Map.prototype, 'set', {
    ...real,
    value(this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (key === device) {
        throw new Error('record broke')
      }
      return Reflect.apply(set, this, [key, value])
    }
  })
  return () => {
    Object.defineProperty(Map.prototype, 'set', real)
  }
}

/** The message of the failure a send ended with, or `sent`. */
async function endingOf(send: Promise<unknown>): Promise<string> {
  try {
    await send
    return 'sent'
  } catch (error) {
    return (error as Error).message
  }
}

/** An APNs batch in which the third device fails while the second is still unanswered. */
export async function apnsLaterWorkerFails(): Promise<string> {
  const server = await fake()
  const provider = providerOn(server)
  let restore = (): void => undefined
  const slowForTheSecond = (seen: Seen): void => {
    if (String(seen.headers[':path']).endsWith(THIRD)) {
      restore = breakRecordingOf(THIRD)
      answer(seen, { status: 200 })
      return
    }
    setTimeout(() => answer(seen, { status: 200 }), 80)
  }
  server.steps.push({ status: 200 }, slowForTheSecond, slowForTheSecond)
  try {
    return await endingOf(provider.send({ ...base, tokens: [TOKEN, OTHER, THIRD] }))
  } finally {
    restore()
    provider.close()
    await server.close()
  }
}

/**
 * An FCM batch in which the second worker fails while the first is still unanswered. A worker takes
 * `set` before it waits for a delivery, so recording breaks from the token after the one in flight.
 */
export async function fcmLaterWorkerFails(): Promise<string> {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
  let restore = (): void => undefined
  const provider = new FcmPushProvider({
    projectId: 'demo-project',
    clientEmail: 'push@demo-project.iam.gserviceaccount.com',
    privateKey,
    concurrency: 2,
    fetch: async (url, init): Promise<Response> => {
      if (url === GOOGLE_TOKEN_URL) {
        return new Response(JSON.stringify({ access_token: 'access', expires_in: 3600 }))
      }
      if (String(init.body).includes('device-one')) {
        await pause(80)
      } else {
        restore = breakRecordingOf('device-three')
      }
      return new Response(JSON.stringify({ name: 'projects/demo-project/messages/1' }))
    }
  })
  try {
    const tokens = ['device-one', 'device-two', 'device-three']
    return await endingOf(provider.send({ ...base, tokens }))
  } finally {
    restore()
  }
}

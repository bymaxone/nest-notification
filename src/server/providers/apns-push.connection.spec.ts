/**
 * @fileoverview What the APNs adapter concludes about a connection from how its requests end.
 * @layer infrastructure
 */

import { constants } from 'node:http2'
import type { ClientHttp2Session, ClientHttp2Stream } from 'node:http2'

import { ApnsPushProvider } from './apns-push.provider'
import {
  OTHER,
  THIRD,
  TOKEN,
  answer,
  base,
  cleanup,
  credentials,
  fake,
  providerOn
} from './__tests__/apns-server.fixture'
import type { Fake, Seen, Step } from './__tests__/apns-server.fixture'

const refusedStream: Step = (seen) => seen.stream.close(constants.NGHTTP2_REFUSED_STREAM)

/** A connect that records the sessions it gave. */
function recording(server: Fake) {
  const sessions: ClientHttp2Session[] = []
  const connect = (authority: string): ClientHttp2Session => {
    const session = server.connect(authority)
    sessions.push(session)
    return session
  }
  return { sessions, connect }
}

/** A step that holds its request, and the request once the server has read it. */
function holding(): { step: Step; arrived: Promise<Seen> } {
  let step: Step = () => undefined
  const arrived = new Promise<Seen>((done) => {
    step = (seen) => done(seen)
  })
  return { step, arrived }
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

/** Lets what is already queued on the event loop run, without moving any clock. */
const settled = (): Promise<void> => new Promise((done) => setImmediate(done))

describe('ApnsPushProvider, what a connection is taken to be', () => {
  afterEach(() => {
    jest.useRealTimers()
    return cleanup()
  })

  it('goes on with the batch after a stream refused on a connection that was made', async () => {
    /* Arrange */
    const server = await fake()
    server.steps.push(refusedStream)
    /* Act */
    const sending = providerOn(server).send({ ...base, tokens: [TOKEN, OTHER] })
    /* Assert */
    await expect(sending).resolves.toHaveProperty('results.1.messageId', 'id-cd')
  }, 5_000)

  it('knows a session the host gave already connected as one that was made', async () => {
    /* Arrange */
    const server = await fake()
    const ready = server.connect('https://api.push.apple.com')
    await new Promise<void>((done) => ready.once('connect', () => done()))
    server.steps.push(refusedStream)
    const provider = providerOn(server, { connect: () => ready })
    /* Act */
    const result = await provider.send({ ...base, tokens: [TOKEN, OTHER] })
    /* Assert */
    expect(result.results[1]?.messageId).toBe('id-cd')
  }, 5_000)

  it('stops a batch at the first connect that throws', async () => {
    /* Arrange */
    const connect = jest.fn((): ClientHttp2Session => {
      throw new Error('proxy')
    })
    const provider = new ApnsPushProvider({ ...credentials, connect })
    /* Act */
    await provider.send({ ...base, tokens: [TOKEN, OTHER, THIRD] }).catch(() => undefined)
    /* Assert */
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('goes on after a request that a connected session refused to open', async () => {
    /* Arrange */
    const server = await fake()
    const ready = server.connect('https://api.push.apple.com')
    await new Promise<void>((done) => ready.once('connect', () => done()))
    jest.spyOn(ready, 'request').mockImplementationOnce(() => {
      throw new Error('no stream')
    })
    let given = false
    const connect = (authority: string): ClientHttp2Session => {
      const session = given ? server.connect(authority) : ready
      given = true
      return session
    }
    /* Act */
    const result = await providerOn(server, { connect }).send({ ...base, tokens: [TOKEN, OTHER] })
    /* Assert */
    expect(result.results.map((r) => r.messageId)).toEqual([undefined, 'id-cd'])
  }, 5_000)

  it('goes on with a batch that waited behind a request that got no answer', async () => {
    /* Arrange */
    const server = await fake()
    server.steps.push(() => undefined)
    const provider = providerOn(server, { timeoutMs: 150 })
    /* Act */
    const first = provider.send({ ...base, tokens: TOKEN })
    const second = await provider.send({ ...base, tokens: [OTHER, THIRD] })
    await first
    /* Assert */
    expect(second.results.map((r) => r.messageId)).toEqual([undefined, 'id-ef'])
  }, 5_000)

  it('does not count a connection as accepted on a refused request', async () => {
    /* Arrange */
    const server = await fake()
    const refused: Step = { status: 403, reason: 'InvalidProviderToken' }
    server.steps.push({ status: 400, reason: 'BadDeviceToken' }, refused, refused, refused)
    const provider = providerOn(server)
    await provider.send({ ...base, tokens: TOKEN })
    /* Act */
    await provider.send({ ...base, tokens: [TOKEN, OTHER, THIRD] }).catch(() => undefined)
    /* Assert */
    expect(server.requests).toHaveLength(2)
  }, 5_000)

  it.each([null, ''])(
    'does not count a connection as accepted on a 200 whose apns-id is %p',
    async (apnsId) => {
      /* Arrange */
      const server = await fake()
      const refused: Step = { status: 403, reason: 'InvalidProviderToken' }
      server.steps.push({ status: 200, apnsId }, refused, refused, refused)
      const provider = providerOn(server)
      await provider.send({ ...base, tokens: TOKEN })
      /* Act */
      await provider.send({ ...base, tokens: [TOKEN, OTHER, THIRD] }).catch(() => undefined)
      /* Assert */
      expect(server.requests).toHaveLength(2)
    },
    5_000
  )

  it('reads the reason of an answer that arrives in parts', async () => {
    /* Arrange */
    const server = await fake()
    server.steps.push((seen) => {
      seen.stream.respond({ ':status': 400 })
      seen.stream.write('{"reason":')
      setTimeout(() => seen.stream.end('"BadDeviceToken"}'), 30)
    })
    /* Act */
    const result = await providerOn(server).send({ ...base, tokens: TOKEN })
    /* Assert */
    expect(result.results[0]?.reason).toBe('token_invalid')
  }, 5_000)

  it('cancels an answer that goes over the bound, without waiting for it to end', async () => {
    /* Arrange: the answer never ends, and the request bound is longer than the test's */
    const server = await fake()
    let reset: Promise<number | undefined> | undefined
    server.steps.push((seen) => {
      reset = new Promise((done) => seen.stream.on('close', () => done(seen.stream.rstCode)))
      seen.stream.respond({ ':status': 400 })
      seen.stream.write(`{"reason":"BadDeviceToken","pad":"${'x'.repeat(70_000)}`)
    })
    /* Act */
    const result = await providerOn(server, { timeoutMs: 30_000 }).send({ ...base, tokens: TOKEN })
    /* Assert */
    expect(result.results[0]?.reason).toBe('unknown')
    expect(await reset).toBe(constants.NGHTTP2_CANCEL)
  }, 5_000)

  it('repeats an expired token once, however late the second refusal comes', async () => {
    /* Arrange: the clock moves 25 minutes before each of the two refusals is read */
    const clock = jest.spyOn(Date, 'now').mockReturnValue(0)
    const server = await fake()
    const provider = providerOn(server)
    await provider.send({ ...base, tokens: TOKEN })
    const expiredAt =
      (at: number): Step =>
      (seen) => {
        clock.mockReturnValue(at)
        answer(seen, { status: 403, reason: 'ExpiredProviderToken' })
      }
    server.steps.push(expiredAt(25 * 60_000), expiredAt(50 * 60_000))
    /* Act */
    await provider.send({ ...base, tokens: OTHER }).catch(() => undefined)
    /* Assert */
    expect(server.requests).toHaveLength(3)
  }, 5_000)

  it('lets the other request of a timed-out connection finish, and puts new ones elsewhere', async () => {
    /* Arrange: two requests held on one connection, the second sent later than the first */
    const server = await fake()
    const { sessions, connect } = recording(server)
    const provider = providerOn(server, { connect, timeoutMs: 600 })
    await provider.send({ ...base, tokens: TOKEN })
    const first = holding()
    const other = holding()
    server.steps.push(first.step, other.step)
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    const timesOut = provider.send({ ...base, tokens: OTHER })
    await first.arrived
    jest.advanceTimersByTime(300)
    const finishes = provider.send({ ...base, tokens: THIRD })
    const held = await other.arrived
    jest.advanceTimersByTime(300)
    await timesOut
    await settled()
    /* Act */
    const openWhileOneRuns = sessions[0]?.closed === false
    await provider.send({ ...base, tokens: TOKEN })
    answer(held, { status: 200 })
    const finished = await finishes
    /* Assert */
    expect(openWhileOneRuns).toBe(true)
    expect(finished.results[0]?.messageId).toBe('id-ef')
    expect(server.requests.map((r) => r.connection)).toEqual([0, 0, 0, 1])
    expect(sessions[0]?.closed).toBe(true)
  }, 5_000)

  it('keeps the newer connection when a second request of an older one times out', async () => {
    /* Arrange */
    const server = await fake()
    const provider = providerOn(server, { timeoutMs: 600 })
    await provider.send({ ...base, tokens: TOKEN })
    const first = holding()
    const other = holding()
    server.steps.push(first.step, other.step)
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    const one = provider.send({ ...base, tokens: OTHER })
    await first.arrived
    jest.advanceTimersByTime(300)
    const two = provider.send({ ...base, tokens: THIRD })
    await other.arrived
    jest.advanceTimersByTime(300)
    await one
    await provider.send({ ...base, tokens: TOKEN })
    jest.advanceTimersByTime(300)
    await two
    /* Act */
    await provider.send({ ...base, tokens: TOKEN })
    /* Assert */
    expect(server.requests.map((r) => r.connection)).toEqual([0, 0, 0, 1, 1])
  }, 5_000)

  it('answers a request whose stream failed with an error as unknown, read from how it closed', async () => {
    /* Arrange: the second request is held by the server, so its stream stays open on the client */
    const server = await fake()
    const held = holding()
    server.steps.push({ status: 200 }, held.step)
    let requests: jest.SpiedFunction<ClientHttp2Session['request']> | undefined
    const connect = (authority: string): ClientHttp2Session => {
      const session = server.connect(authority)
      requests = jest.spyOn(session, 'request')
      return session
    }
    const sending = providerOn(server, { connect }).send({ ...base, tokens: [TOKEN, OTHER] })
    await held.arrived
    const stream = requests?.mock.results[1]?.value
    expect(stream?.listenerCount('error')).toBe(1)
    /* Act */
    stream?.destroy(new Error('stream failed'))
    const result = await sending
    /* Assert */
    expect(result.results[1]).toEqual({
      token: OTHER,
      reason: 'provider_unavailable',
      retryable: false
    })
  }, 5_000)

  it('answers the request of a session that failed with an error as unknown, read from its stream', async () => {
    /* Arrange: the second request is held by the server, so its session stays open */
    const server = await fake()
    const held = holding()
    server.steps.push({ status: 200 }, held.step)
    const { sessions, connect } = recording(server)
    const sending = providerOn(server, { connect }).send({ ...base, tokens: [TOKEN, OTHER] })
    await held.arrived
    const session = sessions[0]
    expect(session?.listenerCount('error')).toBe(1)
    /* Act */
    session?.destroy(new Error('session failed'))
    const result = await sending
    /* Assert */
    expect(result.results[1]).toEqual({
      token: OTHER,
      reason: 'provider_unavailable',
      retryable: false
    })
  }, 5_000)
})

describe('ApnsPushProvider, what is left of a connection or a stream it gave up', () => {
  afterEach(cleanup)

  /* A session that threw instead of opening a request is not offered the next one. */
  it('closes a session that cannot open a request, and sends the next one on a new session', async () => {
    /* Arrange */
    const server = await fake()
    const { sessions, connect } = recording(server)
    const provider = providerOn(server, {
      connect: (authority) => {
        const session = connect(authority)
        if (sessions.length === 1) {
          jest.spyOn(session, 'request').mockImplementationOnce(() => {
            throw new Error('no stream')
          })
        }
        return session
      }
    })
    await provider.send({ ...base, tokens: TOKEN }).catch(() => undefined)
    /* Act */
    await provider.send({ ...base, tokens: TOKEN })
    /* Assert */
    expect(sessions.map((session) => session.closed || session.destroyed)).toEqual([true, false])
  }, 5_000)

  /* The server is told the request was given up, so it does not go on holding the stream. */
  it('cancels the stream of a request that ran out of time', async () => {
    /* Arrange */
    const server = await fake()
    const held = holding()
    server.steps.push(held.step)
    const sending = providerOn(server, { timeoutMs: 150 })
      .send({ ...base, tokens: TOKEN })
      .catch(() => undefined)
    const { stream } = await held.arrived
    const reset = new Promise<number | undefined>((done) => {
      stream.once('close', () => done(stream.rstCode))
    })
    /* Act */
    await sending
    const code = await Promise.race([reset, pause(1_000).then(() => 'still open')])
    /* Assert */
    expect(code).toBe(constants.NGHTTP2_CANCEL)
  }, 5_000)

  /* The request is given up on at its bound, whether or not its stream ever reports being closed. */
  it('ends a request at its time bound when its stream never reports being closed', async () => {
    /* Arrange */
    const server = await fake()
    server.steps.push(() => undefined)
    const streams: ClientHttp2Stream[] = []
    const opened: ClientHttp2Session[] = []
    const provider = providerOn(server, {
      timeoutMs: 150,
      connect: (authority) => {
        const session = server.connect(authority)
        opened.push(session)
        const open = session.request.bind(session)
        jest.spyOn(session, 'request').mockImplementation((headers, options) => {
          const stream = open(headers, options)
          jest.spyOn(stream, 'close').mockImplementation(() => undefined)
          streams.push(stream)
          return stream
        })
        return session
      }
    })
    /* Act */
    let giveUp: NodeJS.Timeout | undefined
    const ended = await Promise.race([
      provider.send({ ...base, tokens: TOKEN }).then(() => 'ended'),
      new Promise<string>((done) => {
        giveUp = setTimeout(() => done('still waiting'), 2_000)
      })
    ])
    clearTimeout(giveUp)
    streams.forEach((stream) => stream.destroy())
    opened.forEach((session) => session.destroy())
    /* Assert */
    expect(ended).toBe('ended')
  }, 5_000)

  /* An answered request leaves no timer behind that would later give up on its connection. */
  it('keeps the connection of an answered request once its time bound has passed', async () => {
    /* Arrange */
    const server = await fake()
    const provider = providerOn(server, { timeoutMs: 200 })
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
    try {
      await provider.send({ ...base, tokens: TOKEN })
      /* The clock passes the bound by a margin no scheduler delay can change. */
      jest.advanceTimersByTime(350)
      /* Act */
      await provider.send({ ...base, tokens: TOKEN })
    } finally {
      jest.useRealTimers()
    }
    /* Assert */
    expect(server.requests.map((one) => one.connection)).toEqual([0, 0])
  }, 5_000)
})

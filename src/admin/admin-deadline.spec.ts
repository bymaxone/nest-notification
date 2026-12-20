/**
 * @fileoverview Holds the deadline to answering `notification.store_unavailable` for a read that
 * is late or fails, passing a refusal the read raised itself through, and starting no step once
 * the time is up.
 * @layer admin
 */

import { NotificationException } from '@bymax-one/nest-notification'

import { withDeadline } from './admin-deadline'

describe('withDeadline', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('should say how much of the time is left, and never less than nothing', async () => {
    const seen: number[] = []
    const work = withDeadline(
      100,
      async (deadline) => {
        seen.push(deadline.remainingMs())
        await jest.advanceTimersByTimeAsync(30)
        seen.push(deadline.remainingMs())
        jest.setSystemTime(Date.now() + 500)
        seen.push(deadline.remainingMs())
      },
      'delivery_log'
    )
    await work.catch(() => undefined)

    expect(seen).toEqual([100, 70, 0])
  })

  it('should answer what the work answers', async () => {
    await expect(withDeadline(100, async () => 'done', 'delivery_log')).resolves.toBe('done')
  })

  it('should clear its timer once the work is done', async () => {
    await withDeadline(100, async () => 'done', 'delivery_log')

    expect(jest.getTimerCount()).toBe(0)
  })

  it('should answer store_unavailable when the work is late', async () => {
    const late = withDeadline(100, () => new Promise<never>(() => undefined), 'delivery_log')
    const outcome = late.catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(100)

    const error = await outcome
    expect(error).toBeInstanceOf(NotificationException)
    expect((error as NotificationException).code).toBe('notification.store_unavailable')
  })

  it('should say in its details that the cause is the timeout', async () => {
    const outcome = withDeadline(
      100,
      () => new Promise<never>(() => undefined),
      'delivery_log'
    ).catch((error: unknown) => error as NotificationException)
    await jest.advanceTimersByTimeAsync(100)

    const error = await outcome
    expect((error.getResponse() as { error: { details: unknown } }).error.details).toEqual({
      reason: 'timeout',
      store: 'delivery_log'
    })
  })

  it('should raise the same refusal, with the timeout reason, from a late step', async () => {
    let raised: unknown
    const outcome = withDeadline(
      100,
      async (deadline) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        try {
          deadline.assertOpen()
        } catch (error) {
          raised = error
        }
      },
      'delivery_log'
    ).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(200)
    await outcome

    expect(raised).toBeInstanceOf(NotificationException)
    expect((raised as NotificationException).code).toBe('notification.store_unavailable')
    expect(
      ((raised as NotificationException).getResponse() as { error: { details: unknown } }).error
        .details
    ).toEqual({ reason: 'timeout', store: 'delivery_log' })
  })

  it('should not answer before the time is up', async () => {
    let settled = false
    void withDeadline(100, () => new Promise<never>(() => undefined), 'delivery_log').catch(() => {
      settled = true
    })
    await jest.advanceTimersByTimeAsync(99)

    expect(settled).toBe(false)
    await jest.advanceTimersByTimeAsync(1)
  })

  it('should let a step that checks the deadline stop once the time is up', async () => {
    let started = false
    const outcome = withDeadline(
      100,
      async (deadline) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        deadline.assertOpen()
        started = true
      },
      'delivery_log'
    ).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(200)

    expect((await outcome) as NotificationException).toBeInstanceOf(NotificationException)
    expect(started).toBe(false)
  })

  it('should let a step run while the time is not up', async () => {
    const result = await withDeadline(
      100,
      async (deadline) => {
        deadline.assertOpen()
        return 'open'
      },
      'delivery_log'
    )

    expect(result).toBe('open')
  })

  it('should not start a step once the time is up', async () => {
    const started = jest.fn(async () => 'x')
    const outcome = withDeadline(
      100,
      async (deadline) => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return deadline.step(started)
      },
      'delivery_log'
    ).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(200)

    expect((await outcome) as NotificationException).toBeInstanceOf(NotificationException)
    expect(started).not.toHaveBeenCalled()
  })

  it('should refuse the answer of a step that was pending when the time ran out', async () => {
    let afterStep = false
    const outcome = withDeadline(
      100,
      async (deadline) => {
        await deadline.step(() => new Promise((resolve) => setTimeout(resolve, 200)))
        afterStep = true
      },
      'delivery_log'
    ).catch((error: unknown) => error)
    await jest.advanceTimersByTimeAsync(200)

    expect((await outcome) as NotificationException).toBeInstanceOf(NotificationException)
    expect(afterStep).toBe(false)
  })

  it('should hand a step answer back while the time is not up', async () => {
    await expect(
      withDeadline(100, (deadline) => deadline.step(async () => 'open'), 'delivery_log')
    ).resolves.toBe('open')
  })

  it('should keep the original error on cause when the work fails', async () => {
    const original = new Error('store down')

    const error = await withDeadline(
      100,
      async () => {
        throw original
      },
      'delivery_log'
    ).catch((raised: unknown) => raised)

    expect((error as NotificationException).code).toBe('notification.store_unavailable')
    expect((error as NotificationException).cause).toBeInstanceOf(Error)
    expect(((error as NotificationException).cause as Error).message).toBe('store down')
  })

  it('should pass a refusal the work raised through unchanged', async () => {
    const refusal = new NotificationException('INVALID_QUERY', { field: 'cursor' })

    await expect(
      withDeadline(
        100,
        async () => {
          throw refusal
        },
        'delivery_log'
      )
    ).rejects.toBe(refusal)
  })
})

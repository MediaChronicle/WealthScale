import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, fetchJson } from './client'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('passes cancellation through to fetch', async () => {
  const signal = new AbortController().signal
  const fetcher = vi.fn().mockResolvedValue(new Response('{"ok":true}'))
  vi.stubGlobal('fetch', fetcher)
  expect(await fetchJson('/test', signal)).toEqual({ ok: true })
  expect(fetcher).toHaveBeenCalledWith('/test', {
    signal: expect.any(AbortSignal),
  })
})

function waitForAbort(signal?: AbortSignal | null): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    signal?.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    })
  })
}

it.each([false, true])(
  'times out stalled requests with caller cancellation %s',
  async (withCallerSignal) => {
    vi.useFakeTimers()
    const fetcher = vi.fn<typeof fetch>((_url, options) =>
      waitForAbort(options?.signal),
    )
    vi.stubGlobal('fetch', fetcher)
    const callerSignal = withCallerSignal
      ? new AbortController().signal
      : undefined
    const result = expect(
      fetchJson('/test', callerSignal),
    ).rejects.toMatchObject({
      name: 'TimeoutError',
    })

    await vi.advanceTimersByTimeAsync(14_999)
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).not.toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await result
    expect(callerSignal?.aborted).not.toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('preserves caller cancellation before the deadline and clears the timer', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  const error = new DOMException('Cancelled', 'AbortError')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((_url, options) => waitForAbort(options?.signal)),
  )
  const result = expect(fetchJson('/test', controller.signal)).rejects.toBe(
    error,
  )

  controller.abort(error)

  await result
  expect(vi.getTimerCount()).toBe(0)
})

it('preserves an already aborted caller signal', async () => {
  const error = new DOMException('Cancelled', 'AbortError')
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((_url, options) => waitForAbort(options?.signal)),
  )
  await expect(fetchJson('/test', AbortSignal.abort(error))).rejects.toBe(error)
})

it('keeps the deadline active while reading the response body', async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_url, options) => {
      return new Response(
        new ReadableStream({
          start(controller): void {
            options?.signal?.addEventListener(
              'abort',
              () => controller.error(options.signal?.reason),
              { once: true },
            )
          },
        }),
      )
    }),
  )
  const result = expect(fetchJson('/test')).rejects.toMatchObject({
    name: 'TimeoutError',
  })

  await vi.advanceTimersByTimeAsync(15_000)
  await result
  expect(vi.getTimerCount()).toBe(0)
})

it('clears the deadline after a successful response', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"ok":true}')))

  expect(await fetchJson('/test')).toEqual({ ok: true })
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects HTTP errors before interpreting the body', async () => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response('offline', { status: 503 })),
  )
  await expect(fetchJson('/test')).rejects.toMatchObject({
    name: 'ApiError',
    status: 503,
  })
  expect(new ApiError(404, 'Missing')).toBeInstanceOf(Error)
  expect(vi.getTimerCount()).toBe(0)
})

it('preserves abort errors', async () => {
  const error = new DOMException('Cancelled', 'AbortError')
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error))
  await expect(fetchJson('/test')).rejects.toBe(error)
})

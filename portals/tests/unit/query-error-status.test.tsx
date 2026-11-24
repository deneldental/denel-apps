/**
 * Task 8.20-B3 — what a failed `useApiQuery` read carries.
 *
 * The hook threw `new Error(res.error)` and dropped everything else the answer held, so a screen that had to
 * tell one failure from another (the patient record page: a 404 is "not available", anything else goes back
 * to the list) had only the words of the message. The error is now an `ApiQueryError`: the message is
 * exactly what it was (the callers that read it keep working), and it also carries the HTTP status the client
 * saw (`httpStatus`) and the server's `code`. A screen decides on `errorHttpStatus(error)`, never on the words.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ApiResponse } from '@/lib/api-client'
import { ApiQueryError, errorHttpStatus, useApiQuery, useRetryUnlessNotFound } from '@/lib/query'

/** `useApiQuery` over a read that answers `answer`, with a client that does not retry. */
function readThatAnswers(answer: ApiResponse<unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => useApiQuery(['read'], async () => answer), { wrapper })
}

describe('a failed read', () => {
  it('keeps the sentence exactly, and carries the status and the code the answer came with', async () => {
    const { result } = readThatAnswers({
      success: false,
      error: 'Patient not found',
      code: 'NOT_THERE',
      httpStatus: 404,
    })

    await waitFor(() => expect(result.current.isError).toBe(true))

    const error = result.current.error
    expect(error).toBeInstanceOf(Error)
    expect(error).toBeInstanceOf(ApiQueryError)
    // It names itself, so a log or a stack says what kind of failure it was.
    expect(error?.name).toBe('ApiQueryError')
    // What every existing caller reads is unchanged.
    expect(error?.message).toBe('Patient not found')
    expect(errorHttpStatus(error)).toBe(404)
    expect((error as ApiQueryError).code).toBe('NOT_THERE')
  })

  it('a failure with no status says none, and one with no sentence still says what it said before', async () => {
    const { result } = readThatAnswers({ success: false })

    await waitFor(() => expect(result.current.isError).toBe(true))

    expect(result.current.error?.message).toBe('Failed to load')
    expect(errorHttpStatus(result.current.error)).toBeUndefined()
    expect((result.current.error as ApiQueryError).code).toBeUndefined()
  })

  it('a read that succeeds is untouched', async () => {
    const { result } = readThatAnswers({ success: true, data: { id: 'p-1' } })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(result.current.data).toEqual({ id: 'p-1' })
    expect(result.current.error).toBeNull()
  })
})

// Follow-up 1: a 404 is an answer, not a failure, so a read that treats it as one (the patient record page)
// passes this as its `retry`: a 404 is never asked for again, and any other failure keeps whatever retry the
// app's QueryClient is set to (`retry: 1` in providers.tsx; none in the tests' client).
describe('useRetryUnlessNotFound', () => {
  type AppRetry = boolean | number | ((failureCount: number, error: Error) => boolean)

  /** The `retry` the hook gives, under a client whose own default `retry` is `appRetry` (none: not set). */
  function retryUnder(appRetry?: AppRetry) {
    const client = new QueryClient(
      appRetry === undefined ? {} : { defaultOptions: { queries: { retry: appRetry } } }
    )
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    return renderHook(() => useRetryUnlessNotFound(), { wrapper }).result.current
  }

  const notFound = new ApiQueryError('Patient not found', 404)
  const failed = new ApiQueryError('Failed', 500)

  it('never retries a 404, whatever the app is set to', () => {
    const settings: Array<AppRetry | undefined> = [undefined, false, true, 1, 5, () => true]
    for (const appRetry of settings) {
      expect(retryUnder(appRetry)(0, notFound)).toBe(false)
    }
  })

  it('keeps a number: that many retries, then no more', () => {
    const retry = retryUnder(1)

    expect(retry(0, failed)).toBe(true)
    expect(retry(1, failed)).toBe(false)
  })

  it('keeps no retry at all (the tests’ client), and retrying for ever', () => {
    expect(retryUnder(false)(0, failed)).toBe(false)
    expect(retryUnder(true)(7, failed)).toBe(true)
  })

  it('keeps a function, handing it the failure count and the error', () => {
    const app = vi.fn((failureCount: number) => failureCount < 2)
    const retry = retryUnder(app)

    expect(retry(1, failed)).toBe(true)
    expect(retry(2, failed)).toBe(false)
    expect(app).toHaveBeenCalledWith(1, failed)
  })

  it('keeps TanStack’s own three when the app sets nothing', () => {
    const retry = retryUnder(undefined)

    expect(retry(2, failed)).toBe(true)
    expect(retry(3, failed)).toBe(false)
  })

  it('an error that is not a read’s, with no status, follows the app as well', () => {
    expect(retryUnder(1)(0, new Error('Network down'))).toBe(true)
    expect(retryUnder(1)(1, new Error('Network down'))).toBe(false)
  })
})

describe('errorHttpStatus', () => {
  it('reads the status of a failed read, and nothing from anything else', () => {
    expect(errorHttpStatus(new ApiQueryError('Patient not found', 404))).toBe(404)
    expect(errorHttpStatus(new ApiQueryError('Failed', 500, 'SOME_CODE'))).toBe(500)
    expect(errorHttpStatus(new ApiQueryError('No status here'))).toBeUndefined()

    // The words are not a status, and neither is anything that did not come from a read.
    expect(errorHttpStatus(new Error('Patient not found'))).toBeUndefined()
    expect(errorHttpStatus({ status: 404 })).toBeUndefined()
    expect(errorHttpStatus('404')).toBeUndefined()
    expect(errorHttpStatus(null)).toBeUndefined()
    expect(errorHttpStatus(undefined)).toBeUndefined()
  })
})

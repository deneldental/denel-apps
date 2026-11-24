/**
 * Task 8.20-B3 — the portal's API client tells a screen WHICH failure it met.
 *
 * `apiClient` handed back the server's body as it came, so a failed answer carried no HTTP status: a screen
 * that had to tell a 404 from a 500 could only read the words of the error (the payment-plan page matches
 * "not found" in the text), and the words change. A failed answer now carries `httpStatus`, set by the client
 * and never by the server, beside the body the server wrote. `status` is not the name: it is already a
 * string some bodies carry (a record's own status). A 401 (the session handler's business) and a 403 (its
 * `code`, and `isForbiddenError`) keep the shapes `api-client-forbidden.test.ts` pins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api-client'

const fetchMock = vi.fn()

/**
 * The server answers `status` with this body (an object is sent as JSON, a string as it is, nothing as no
 * body). A fresh response for every request, and the CSRF token a write asks for first.
 */
function serverAnswers(status: number, body?: unknown) {
  fetchMock.mockImplementation(async (url: string) => {
    if (String(url).endsWith('/api/csrf')) return new Response(JSON.stringify({ token: 'tok' }))
    const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body)
    return new Response(text, { status })
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a failed answer carries the HTTP status', () => {
  it('a JSON error body is kept as the server wrote it, with the status beside it', async () => {
    // The server's own body for a record that is not there: no `success`, no `code`.
    serverAnswers(404, { error: 'Patient not found' })
    expect(await api.get('/api/patients/p-1')).toEqual({
      error: 'Patient not found',
      httpStatus: 404,
    })

    // Everything the server sent stays, whichever status it was.
    serverAnswers(409, {
      success: false,
      error: 'Visit already invoiced',
      code: 'VISIT_ALREADY_INVOICED',
      details: { appointmentId: 'v-1' },
    })
    expect(await api.post('/api/worklist/v-1/invoice', {})).toEqual({
      success: false,
      error: 'Visit already invoiced',
      code: 'VISIT_ALREADY_INVOICED',
      details: { appointmentId: 'v-1' },
      httpStatus: 409,
    })

    serverAnswers(500, { error: 'Failed' })
    expect(await api.get('/api/anything')).toEqual({ error: 'Failed', httpStatus: 500 })
  })

  it('an empty answer and a page that is not JSON keep their sentence and carry the status too', async () => {
    serverAnswers(502)
    expect(await api.get('/api/anything')).toEqual({
      success: false,
      error: 'Request failed (502)',
      httpStatus: 502,
    })

    serverAnswers(404, '<html>404 Not Found</html>')
    expect(await api.get('/api/anything')).toEqual({
      success: false,
      error: 'Request failed (404)',
      httpStatus: 404,
    })
  })

  it('a failed answer whose JSON is not an object is returned as it is', async () => {
    serverAnswers(500, ['a'])
    expect(await api.get('/api/anything')).toEqual(['a'])
  })

  // "Set by the client and never by the server": a body that carries its own `httpStatus` does not get to
  // say which failure this was.
  it('the status the client saw wins over one the body claims', async () => {
    serverAnswers(404, { error: 'Patient not found', httpStatus: 200 })

    expect(await api.get('/api/patients/p-1')).toEqual({
      error: 'Patient not found',
      httpStatus: 404,
    })
  })
})

describe('what carries none', () => {
  it('a successful answer', async () => {
    serverAnswers(200, { success: true, data: { id: 'p-1' } })
    const res = await api.get('/api/patients/p-1')

    expect(res).toEqual({ success: true, data: { id: 'p-1' } })
    expect(res).not.toHaveProperty('httpStatus')

    serverAnswers(204)
    expect(await api.delete('/api/anything/1')).toEqual({ success: true })
  })

  it('a 401 and a 403 stay as api-client-forbidden.test.ts pins them', async () => {
    serverAnswers(401, { error: 'Not authenticated' })
    expect(await api.get('/api/anything')).not.toHaveProperty('httpStatus')

    serverAnswers(403, { error: 'Unauthorized' })
    expect(await api.get('/api/anything')).not.toHaveProperty('httpStatus')
  })

  it('a request that fails outright: there was no answer to read a status from', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockRejectedValue(new Error('Network down'))

    const res = await api.get('/api/anything')

    expect(res).toEqual({ error: 'Network down', success: false })
    expect(res).not.toHaveProperty('httpStatus')
  })
})

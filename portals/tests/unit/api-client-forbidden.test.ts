/**
 * Task 8.10 (P2-02) — what the portal's API client says when the server answers 403.
 *
 * The client threw the answer's body away and returned the bare word "Unauthorized" for EVERY 403, so a
 * refused button said a word that means "not signed in" (a different thing: that is a 401), and the
 * sentence the server had written for the person ("Only an administrator can …") never reached the
 * screen. The client now reads the answer. Only a bare "Unauthorized" / "Forbidden" (the client's own
 * word, or the server's, which says the same nothing) becomes one sentence a person can act on; any
 * other sentence the server wrote is kept, and its `code` is handed on beside it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, FORBIDDEN_MESSAGE, isForbiddenError, setOnSessionExpired } from '@/lib/api-client'

const PERMISSION_SENTENCE = 'You do not have permission to do that. Ask an administrator.'

const fetchMock = vi.fn()

/**
 * The server answers `status` with this body (an object is sent as JSON, a string as it is). A fresh
 * response for every request, and the CSRF token a write asks for first, so a write reaches its answer.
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
  setOnSessionExpired(null)
  vi.unstubAllGlobals()
})

describe('a 403 from the server', () => {
  it("a bare 'Unauthorized' becomes the permission sentence", async () => {
    // The server's own bare word (the permission checks answer `{ error: 'Unauthorized' }`)…
    serverAnswers(403, { error: 'Unauthorized' })
    expect(await api.get('/api/patient-media/documents/d-1')).toEqual({
      success: false,
      error: PERMISSION_SENTENCE,
    })

    // …its other bare word, with the code it came with (the code is kept)…
    serverAnswers(403, { error: 'Forbidden', code: 'FORBIDDEN' })
    expect(await api.get('/api/dashboard/stats')).toEqual({
      success: false,
      error: PERMISSION_SENTENCE,
      code: 'FORBIDDEN',
    })

    // …and an answer with no body at all, or one that is not JSON, which used to be the same word.
    serverAnswers(403)
    expect(await api.get('/api/anything')).toMatchObject({
      success: false,
      error: PERMISSION_SENTENCE,
    })
    serverAnswers(403, '<html>403 Forbidden</html>')
    expect(await api.get('/api/anything')).toMatchObject({
      success: false,
      error: PERMISSION_SENTENCE,
    })
  })

  it('a server sentence and its code are kept', async () => {
    serverAnswers(403, {
      error: 'Only an administrator can change this person’s login.',
      code: 'ADMINISTRATOR_ONLY',
    })

    const res = await api.get('/api/specialists/s-1')

    expect(res.success).toBe(false)
    // The more specific sentence wins: the permission sentence never replaces it.
    expect(res.error).toBe('Only an administrator can change this person’s login.')
    expect(res.code).toBe('ADMINISTRATOR_ONLY')
  })

  it('the sentence is the same for a write', async () => {
    // A refused delete is the case the buttons used to offer.
    serverAnswers(403, { error: 'Unauthorized' })

    const res = await api.delete('/api/expenses/e-1')

    expect(res).toEqual({ success: false, error: PERMISSION_SENTENCE })
  })
})

// Fix round 1: a screen that has to know "this is a plain refusal" (the payment-plan page shows a Lock
// state for one) must not match the old bare word on its own: the client no longer returns it. It asks
// `isForbiddenError`, which is true for the permission sentence AND for the bare words, so an answer
// shaped the old way and the new sentence both count. A screen decides on `res.code` or the status wherever
// it can; this is the one text check, and it is not true for a server sentence or a 401.
describe('isForbiddenError', () => {
  it('exports the one sentence the client says', () => {
    expect(FORBIDDEN_MESSAGE).toBe(PERMISSION_SENTENCE)
  })

  it('is true for the permission sentence and for the bare words, in any case', () => {
    expect(isForbiddenError(FORBIDDEN_MESSAGE)).toBe(true)
    expect(isForbiddenError('Unauthorized')).toBe(true)
    expect(isForbiddenError('unauthorized.')).toBe(true)
    expect(isForbiddenError('Forbidden')).toBe(true)
    expect(isForbiddenError('  FORBIDDEN  ')).toBe(true)
  })

  it('is false for a server sentence, a 401, another failure and nothing at all', () => {
    expect(isForbiddenError('Only an administrator can change this person’s login.')).toBe(false)
    expect(isForbiddenError('Not authenticated')).toBe(false)
    expect(isForbiddenError('Payment plan not found')).toBe(false)
    expect(isForbiddenError('Failed to load payment plan')).toBe(false)
    expect(isForbiddenError('')).toBe(false)
    expect(isForbiddenError(null)).toBe(false)
    expect(isForbiddenError(undefined)).toBe(false)
  })

  it('is true for what the client itself answers to a 403', async () => {
    serverAnswers(403, { error: 'Unauthorized' })
    expect(isForbiddenError((await api.get('/api/payment-plans/plan-1')).error)).toBe(true)

    serverAnswers(403, { error: 'Forbidden', code: 'FORBIDDEN' })
    expect(isForbiddenError((await api.get('/api/google-calendar/oauth-config')).error)).toBe(true)

    // …and not for a refusal the server explained, or for a 401.
    serverAnswers(403, { error: 'Only an administrator can change this person’s login.' })
    expect(isForbiddenError((await api.get('/api/specialists/s-1')).error)).toBe(false)
    serverAnswers(401, { error: 'Not authenticated' })
    expect(isForbiddenError((await api.get('/api/dashboard/stats')).error)).toBe(false)
  })
})

describe('a 401 from the server', () => {
  it('401 is unchanged', async () => {
    const onExpired = vi.fn()
    setOnSessionExpired(onExpired)
    serverAnswers(401, { error: 'Not authenticated' })

    const res = await api.get('/api/dashboard/stats')

    // Still "Not authenticated", still reported to the global handler, and never the permission sentence.
    expect(res).toEqual({ error: 'Not authenticated', success: false })
    expect(onExpired).toHaveBeenCalledTimes(1)
  })
})

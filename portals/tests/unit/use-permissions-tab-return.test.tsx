/**
 * Task 8.20-D — coming back to the browser tab must not close open dialogs or wipe typed text.
 *
 * `usePermissions` reads the person's permissions again every time the tab becomes visible (it catches a
 * role change an administrator made while the tab was in the background). That read began with
 * `setIsLoading(true)`, and pages gate their whole render on that flag (`if (permissionsLoading) return null`
 * in Scheduling, Patients, Medical records, Services, Catalog, Activity, Reminders and Settings, and the
 * shared `PermissionGuard` shows its fallback), so every return to the tab unmounted every open dialog and
 * form on those pages: whatever a person was typing came back empty.
 *
 * The loading flag now means "the first answer has not arrived yet", not "a refresh is running":
 *
 *  - the first load and an explicit `refetch()` are FOREGROUND loads and behave as they always did;
 *  - the refresh a tab return starts is a BACKGROUND load: it never raises the flag, replaces the data when
 *    it succeeds, and when it fails (network, non-2xx, a body that is not `success`, a read of the session
 *    that answers with an error) keeps what was held and only logs, because the server enforces every
 *    permission anyway. With NO good answer held yet there is nothing to keep, so it reports the failure like
 *    a foreground load (`error` set, data null): a failure never ends with no data and no error;
 *  - a read of the session that answers `{ data: null, error }` (Better Auth does not throw for a 5xx or a
 *    429) is a failure like any other; only `data: null` with NO error means nobody is signed in;
 *  - only the latest request may change state, so a slow earlier answer cannot overwrite a later one.
 *
 * `authClient.getSession` and `fetch` are mocked, and every call they answer does so on a LATER turn of the
 * event loop, as a network does (an answer in the same breath as the event hides the loading flag from React,
 * which batches the two updates: the old hook then looked innocent). The tab return is the `visibilitychange`
 * event the browser sends the document. The last block renders the two real shapes of the page gate (a page
 * that returns null while `isLoading`, and the shared `PermissionGuard`) and checks that the SAME form, with
 * its text, is still on screen afterwards.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({ authClient: { getSession: vi.fn() } }))

import { authClient } from '@/lib/auth-client'
import { PermissionGuard } from '@/shared/components/permission-guard'
import { type PermissionsData, usePermissions } from '@/shared/hooks/use-permissions'

const HOOK_LOG = '[usePermissions] Error:'

const getSession = vi.mocked(authClient.getSession) as unknown as ReturnType<typeof vi.fn>
const fetchMock = vi.fn()
let errorSpy: MockInstance<typeof console.error>

const RECEPTIONIST: PermissionsData = {
  roleId: 'receptionist',
  roleName: 'Receptionist',
  isAdmin: false,
  permissions: { patients: ['read', 'create'], appointments: ['read', 'update'] },
  menuItems: [],
}
const DOCTOR: PermissionsData = {
  roleId: 'doctor',
  roleName: 'Doctor',
  isAdmin: false,
  permissions: { patients: ['read'] },
  menuItems: [],
}
const LAB_TECHNICIAN: PermissionsData = {
  roleId: 'lab_technician',
  roleName: 'Lab Technician',
  isAdmin: false,
  permissions: { labs: ['read'] },
  menuItems: [],
}
const ADMIN: PermissionsData = {
  roleId: 'admin',
  roleName: 'Administrator',
  isAdmin: true,
  permissions: {},
  menuItems: [],
}

function fresh<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

/** What `GET /api/auth/permissions` answers: a new object on every call, as a real response body is. */
function answer(data: PermissionsData): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ success: true, data: fresh(data) }),
  } as Response
}
function refused(status: number): Response {
  return { ok: false, status, json: async () => ({}) } as Response
}
function notSuccess(error: string): Response {
  return { ok: true, status: 200, json: async () => ({ success: false, error }) } as Response
}

// ── A network that answers on a later turn ────────────────────────────────────────────────────────────

/** Calls the mocks are still answering; `flush` waits for them. A call the test HOLDS is not in here. */
const inFlight = new Set<Promise<unknown>>()

/** A call that answers (or throws) on a later turn of the event loop, never in the same breath as its caller. */
function later<T>(outcome: () => T): Promise<T> {
  const call = new Promise<T>((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(outcome())
      } catch (error) {
        reject(error)
      }
    }, 0)
  })
  inFlight.add(call)
  const forget = () => inFlight.delete(call)
  call.then(forget, forget)
  return call
}

/** A call that stays open until the test lets it finish, as a slow network does. */
type Held<T> = { promise: Promise<T>; finish: (value: T) => void }
function held<T>(): Held<T> {
  let finish: (value: T) => void = () => {}
  const promise = new Promise<T>((resolve) => {
    finish = resolve
  })
  return { promise, finish }
}

/** From now on `getSession` says this person is signed in (or nobody is). */
function sessionIs(user: { id: string } | null) {
  getSession.mockImplementation(() => later(() => ({ data: user ? { user } : null, error: null })))
}
/** The NEXT `getSession` says this person is signed in (or nobody is). */
function nextSessionIs(user: { id: string } | null) {
  getSession.mockImplementationOnce(() =>
    later(() => ({ data: user ? { user } : null, error: null }))
  )
}
/**
 * What a failed read of the session looks like: Better Auth does not throw for a non-2xx answer (a 5xx, a
 * 429), it answers `{ data: null, error }`. Being signed out is `data: null` with NO error.
 */
type SessionError = { status: number; statusText: string; message?: string }
const UNAVAILABLE: SessionError = {
  status: 503,
  statusText: 'Service Unavailable',
  message: 'The server is restarting',
}
/** A proxy's page: no JSON body, so no message. */
const BAD_GATEWAY: SessionError = { status: 502, statusText: 'Bad Gateway' }

/** From now on `getSession` answers with an error and no user. */
function sessionFails(error: SessionError) {
  getSession.mockImplementation(() => later(() => ({ data: null, error })))
}
/** The NEXT `getSession` answers with an error and no user. */
function nextSessionFails(error: SessionError) {
  getSession.mockImplementationOnce(() => later(() => ({ data: null, error })))
}
/** The NEXT read of the permissions answers `response`. */
function serverSays(response: Response) {
  fetchMock.mockImplementationOnce(() => later(() => response))
}
/** The NEXT read of the permissions never gets through. */
function networkDown() {
  fetchMock.mockImplementationOnce(() =>
    later(() => {
      throw new Error('network down')
    })
  )
}

/** The three ways a read of the permissions fails, and the sentence a foreground load keeps of each. */
const FAILURES: Array<[string, () => void, string]> = [
  ['the request fails', networkDown, 'network down'],
  ['the server answers 500', () => serverSays(refused(500)), 'Failed to fetch permissions'],
  [
    'the body says success: false',
    () => serverSays(notSuccess('The permissions could not be read')),
    'The permissions could not be read',
  ],
]

function setTabVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

beforeEach(() => {
  inFlight.clear()
  sessionIs({ id: 'login-1' })
  fetchMock.mockRejectedValue(new Error('no answer was queued for this call'))
  vi.stubGlobal('fetch', fetchMock)
  setTabVisibility('visible')
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  // The hook's own log is expected; anything else (React's "not wrapped in act" above all) is a mistake
  // in the test, and is reported here instead of being swallowed.
  const strays = errorSpy.mock.calls.filter(([first]) => first !== HOOK_LOG)
  errorSpy.mockRestore()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'visibilityState')
  fetchMock.mockReset()
  getSession.mockReset()
  expect(strays).toEqual([])
})

type Seen = { isLoading: boolean; roleId: string | null; error: string | null }

/** The hook inside a host component, recording what it returned on EVERY render. */
function mountHook() {
  const renders: Seen[] = []
  const view = renderHook(() => {
    const value = usePermissions()
    renders.push({ isLoading: value.isLoading, roleId: value.roleId, error: value.error })
    return value
  })
  return { ...view, renders }
}

/** Mount the hook and wait for the first answer. */
async function mountLoaded(first: PermissionsData = RECEPTIONIST) {
  serverSays(answer(first))
  const view = mountHook()
  await waitFor(() => expect(view.result.current.isLoading).toBe(false))
  return view
}

/**
 * Wait until every call the mocks are answering has answered, and then one more turn, so that what the
 * hook does with each answer has run and React has drawn what it caused. It waits for conditions, not for a
 * time (the same idea as `settled` in `_test-utils`).
 */
async function flush() {
  await act(async () => {
    while (inFlight.size > 0) await Promise.allSettled([...inFlight])
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}

/** The tab comes back to the front: the browser tells the document. */
async function tabReturn() {
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await flush()
}

/** Let a call the test was holding open finish. */
async function release<T>(call: Held<T>, value: T) {
  await act(async () => {
    call.finish(value)
  })
  await flush()
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('the first load', () => {
  it('is loading until the answer arrives, then holds the payload', async () => {
    serverSays(answer(RECEPTIONIST))

    const { result, renders } = mountHook()

    expect(renders[0].isLoading).toBe(true)
    expect(result.current.roleId).toBeNull()
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.roleId).toBe('receptionist')
    expect(result.current.roleName).toBe('Receptionist')
    expect(result.current.isAdmin).toBe(false)
    expect(result.current.error).toBeNull()
    expect(result.current.permissions).toEqual(RECEPTIONIST.permissions)
  })

  it('answers hasPermission and canAccess from the payload', async () => {
    const { result } = await mountLoaded(RECEPTIONIST)

    expect(result.current.hasPermission('patients', 'create')).toBe(true)
    expect(result.current.hasPermission('patients', 'delete')).toBe(false)
    expect(result.current.hasPermission('payments', 'read')).toBe(false)
    expect(result.current.canAccess('appointments')).toBe(true)
    expect(result.current.canAccess('payments')).toBe(false)
  })

  it('lets an administrator do everything', async () => {
    const { result } = await mountLoaded(ADMIN)

    expect(result.current.isAdmin).toBe(true)
    expect(result.current.hasPermission('payments', 'delete')).toBe(true)
    expect(result.current.canAccess('anything_at_all')).toBe(true)
  })

  it('asks for the session first and then the permissions route, as the portal, with the cookie', async () => {
    await mountLoaded()

    expect(getSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/auth/permissions'), {
      credentials: 'include',
      headers: { 'X-App-Id': 'portal' },
    })
  })
})

describe('coming back to the tab', () => {
  it('does not raise the loading flag, and never withdraws the permissions, while the refresh runs', async () => {
    const view = await mountLoaded()
    const seenBefore = view.renders.length
    serverSays(answer(RECEPTIONIST))

    await tabReturn()

    expect(fetchMock).toHaveBeenCalledTimes(2) // the refresh really ran
    const during = view.renders.slice(seenBefore)
    expect(during.length).toBeGreaterThan(0) // and drew something: the lists below are not empty by accident
    expect(during.filter((seen) => seen.isLoading)).toEqual([])
    expect(during.filter((seen) => seen.roleId === null)).toEqual([])
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.roleId).toBe('receptionist')
  })

  it('replaces what is held when the refresh brings a changed role', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    expect(view.result.current.hasPermission('patients', 'create')).toBe(true)
    serverSays(answer(DOCTOR))

    await tabReturn()

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.roleName).toBe('Doctor')
    expect(view.result.current.hasPermission('patients', 'read')).toBe(true)
    expect(view.result.current.hasPermission('patients', 'create')).toBe(false)
    expect(view.result.current.hasPermission('appointments', 'read')).toBe(false)
    expect(view.result.current.isLoading).toBe(false)
  })

  it('every tab return refreshes, not only the first', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    serverSays(answer(DOCTOR))
    await tabReturn()
    serverSays(answer(LAB_TECHNICIAN))

    await tabReturn()

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(view.result.current.roleId).toBe('lab_technician')
    expect(view.result.current.isLoading).toBe(false)
  })

  describe.each(FAILURES)('a refresh that fails (%s)', (_how, queueFailure) => {
    it('keeps what was held: the same data, no loading, no error, not even for a moment', async () => {
      const view = await mountLoaded()
      const seenBefore = view.renders.length
      queueFailure()

      await tabReturn()

      expect(fetchMock).toHaveBeenCalledTimes(2) // the refresh really ran
      expect(view.result.current.roleId).toBe('receptionist')
      expect(view.result.current.hasPermission('patients', 'create')).toBe(true)
      expect(view.result.current.isLoading).toBe(false)
      expect(view.result.current.error).toBeNull()
      const during = view.renders.slice(seenBefore)
      expect(
        during.filter((seen) => seen.isLoading || seen.roleId === null || seen.error !== null)
      ).toEqual([])
    })

    it('is a log, nothing more', async () => {
      await mountLoaded()
      queueFailure()

      await tabReturn()

      expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error))
    })

    it('does not stop the next tab return from bringing the new data', async () => {
      const view = await mountLoaded(RECEPTIONIST)
      queueFailure()
      await tabReturn()
      serverSays(answer(DOCTOR))

      await tabReturn()

      expect(view.result.current.roleId).toBe('doctor')
      expect(view.result.current.error).toBeNull()
      expect(view.result.current.isLoading).toBe(false)
    })
  })

  it('a refresh that succeeds clears the error a failed first load left', async () => {
    networkDown()
    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))
    expect(view.result.current.error).toBe('network down')
    serverSays(answer(RECEPTIONIST))

    await tabReturn()

    expect(view.result.current.roleId).toBe('receptionist')
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })

  it('a refresh still in flight leaves the error of a failed first load alone, until it has an answer', async () => {
    networkDown()
    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))
    const slow = held<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)

    await tabReturn()

    expect(view.result.current.error).toBe('network down')
    expect(view.result.current.isLoading).toBe(false)
    await release(slow, answer(RECEPTIONIST))
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.roleId).toBe('receptionist')
  })

  it.each([
    ['an error of null', { data: null, error: null }],
    ['no error at all', { data: null }],
  ])('sets the data to null when the session is gone, answered with %s (the person was signed out elsewhere)', async (_how, signedOut) => {
    const view = await mountLoaded()
    getSession.mockImplementationOnce(() => later(() => signedOut))

    await tabReturn()

    expect(getSession).toHaveBeenCalledTimes(2) // the refresh really ran
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.permissions).toEqual({})
    expect(view.result.current.hasPermission('patients', 'read')).toBe(false)
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.error).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1) // no session, no permissions request
    expect(errorSpy).not.toHaveBeenCalledWith(HOOK_LOG, expect.anything()) // being signed out is no failure
  })

  it('and does not flash the loading state on the way', async () => {
    const view = await mountLoaded()
    const seenBefore = view.renders.length
    nextSessionIs(null)

    await tabReturn()

    const during = view.renders.slice(seenBefore)
    expect(during.length).toBeGreaterThan(0)
    expect(during.filter((seen) => seen.isLoading)).toEqual([])
  })

  it('does nothing while the tab is hidden, and refreshes again once it is visible', async () => {
    const view = await mountLoaded()
    setTabVisibility('hidden')

    await tabReturn()

    expect(getSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(view.result.current.isLoading).toBe(false)

    setTabVisibility('visible')
    serverSays(answer(DOCTOR))
    await tabReturn()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(view.result.current.roleId).toBe('doctor')
  })

  it('stops listening when the page is left', async () => {
    const view = await mountLoaded()
    view.unmount()

    await tabReturn()

    expect(getSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('a failed read of the session is a failure, not a signed-out person', () => {
  it('on a tab return keeps what was held, with the loading flag down, and only logs', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const seenBefore = view.renders.length
    nextSessionFails(UNAVAILABLE)

    await tabReturn()

    expect(getSession).toHaveBeenCalledTimes(2) // the refresh really ran
    expect(fetchMock).toHaveBeenCalledTimes(1) // and had no session to ask the permissions with
    expect(view.result.current.roleId).toBe('receptionist')
    expect(view.result.current.hasPermission('patients', 'create')).toBe(true)
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.error).toBeNull()
    const during = view.renders.slice(seenBefore)
    expect(
      during.filter((seen) => seen.isLoading || seen.roleId === null || seen.error !== null)
    ).toEqual([])
    expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error))
  })

  it('on the first load sets the error and leaves the data null', async () => {
    sessionFails(UNAVAILABLE)

    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))

    expect(view.result.current.error).toBe('The server is restarting')
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.hasPermission('patients', 'read')).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error))
  })

  it('says so in its own words when the answer carries none (a proxy page)', async () => {
    sessionFails(BAD_GATEWAY)

    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))

    expect(view.result.current.error).toBe('Failed to read the session')
    expect(view.result.current.roleId).toBeNull()
  })

  it('an explicit refetch() sets the error and clears the data, as for any other failure', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    nextSessionFails(UNAVAILABLE)

    await act(async () => {
      await view.result.current.refetch()
    })

    expect(view.result.current.error).toBe('The server is restarting')
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.hasPermission('patients', 'read')).toBe(false)
    expect(view.result.current.isLoading).toBe(false)
  })

  it('does not stop the next tab return, once the session can be read again, from bringing the data', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    nextSessionFails(UNAVAILABLE)
    await tabReturn()
    expect(view.result.current.roleId).toBe('receptionist')
    serverSays(answer(DOCTOR))

    await tabReturn()

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })
})

describe('a refresh that fails before any good answer was held is a foreground failure', () => {
  // The tab comes back while the FIRST load is still on its way. The refresh supersedes it (only the latest
  // load may change what is held), so if the refresh fails nothing else will answer: the hook must say so
  // instead of ending with no data and no error.
  describe.each(FAILURES)('(%s)', (_how, queueFailure, sentence) => {
    it('a tab return that supersedes the first load and then fails ends with the error set and loading down', async () => {
      const first = held<Response>()
      fetchMock.mockReturnValueOnce(first.promise)
      const view = mountHook()
      await flush()
      expect(view.result.current.isLoading).toBe(true)
      queueFailure()

      await tabReturn()

      expect(view.result.current.error).toBe(sentence)
      expect(view.result.current.roleId).toBeNull()
      expect(view.result.current.isLoading).toBe(false)
      expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error))
    })

    it('after a good first answer the same failure keeps the data and sets no error', async () => {
      const view = await mountLoaded(RECEPTIONIST)
      queueFailure()

      await tabReturn()

      expect(view.result.current.roleId).toBe('receptionist')
      expect(view.result.current.error).toBeNull()
      expect(view.result.current.isLoading).toBe(false)
    })
  })

  it('the same when the refresh cannot read the session', async () => {
    const first = held<Response>()
    fetchMock.mockReturnValueOnce(first.promise)
    const view = mountHook()
    await flush()
    expect(view.result.current.isLoading).toBe(true)
    nextSessionFails(UNAVAILABLE)

    await tabReturn()

    expect(view.result.current.error).toBe('The server is restarting')
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })

  it('any failure before the first success: the error follows the latest failure and the data stays null', async () => {
    serverSays(refused(500))
    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))
    expect(view.result.current.error).toBe('Failed to fetch permissions')
    networkDown()

    await tabReturn()

    expect(view.result.current.error).toBe('network down')
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })

  it('once an answer has been good, a failed refresh keeps the data again', async () => {
    serverSays(refused(500))
    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))
    serverSays(answer(RECEPTIONIST))
    await tabReturn()
    expect(view.result.current.roleId).toBe('receptionist')
    expect(view.result.current.error).toBeNull()
    networkDown()

    await tabReturn()

    expect(view.result.current.roleId).toBe('receptionist')
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })
})

describe('an explicit refetch() is still a foreground load', () => {
  it('shows the loading state while it runs, keeps what it holds meanwhile, and replaces it after', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const slow = held<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)

    await act(async () => {
      void view.result.current.refetch()
    })
    await flush()

    expect(view.result.current.isLoading).toBe(true)
    expect(view.result.current.roleId).toBe('receptionist')
    await release(slow, answer(DOCTOR))
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.roleId).toBe('doctor')
  })

  it('handed an event, as onClick={refetch} hands it, is still a foreground load', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const slow = held<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)
    const refetch = view.result.current.refetch as unknown as (event: unknown) => Promise<void>

    await act(async () => {
      void refetch(new Event('click'))
    })
    await flush()

    expect(view.result.current.isLoading).toBe(true)
    await release(slow, answer(DOCTOR))
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.roleId).toBe('doctor')
  })

  it.each(
    FAILURES
  )('when %s it sets the error and clears the data, as before', async (_how, queueFailure, sentence) => {
    const view = await mountLoaded(RECEPTIONIST)
    queueFailure()

    await act(async () => {
      await view.result.current.refetch()
    })

    expect(view.result.current.error).toBe(sentence)
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.hasPermission('patients', 'read')).toBe(false)
    expect(view.result.current.isLoading).toBe(false)
    expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error))
  })

  it('clears the error it showed as soon as it starts, and it stays clear once it succeeds', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    serverSays(refused(500))
    await act(async () => {
      await view.result.current.refetch()
    })
    expect(view.result.current.error).toBe('Failed to fetch permissions')
    const slow = held<Response>()
    fetchMock.mockReturnValueOnce(slow.promise)

    await act(async () => {
      void view.result.current.refetch()
    })
    await flush()

    expect(view.result.current.isLoading).toBe(true)
    expect(view.result.current.error).toBeNull()
    await release(slow, answer(DOCTOR))
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.roleId).toBe('doctor')
  })
})

describe('a failed first load is unchanged', () => {
  it.each(
    FAILURES
  )('when %s: the error is set, the data is null and loading ends', async (_how, queueFailure, sentence) => {
    queueFailure()

    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))

    expect(view.result.current.error).toBe(sentence)
    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.hasPermission('patients', 'read')).toBe(false)
    expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error))
  })

  it('a first load that finds nobody signed in ends with no data and no error', async () => {
    sessionIs(null)

    const view = mountHook()
    await waitFor(() => expect(view.result.current.isLoading).toBe(false))

    expect(view.result.current.roleId).toBeNull()
    expect(view.result.current.error).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('two loads at the same time: only the latest may change what is held', () => {
  it('two refreshes, the first answering last: the second answer stands', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const first = held<Response>()
    const second = held<Response>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await tabReturn() // the first refresh reaches the server and waits there
    await tabReturn() // and the second

    await release(second, answer(DOCTOR))
    expect(view.result.current.roleId).toBe('doctor')
    await release(first, answer(LAB_TECHNICIAN)) // the older answer, arriving last

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.hasPermission('labs', 'read')).toBe(false)
    expect(view.result.current.isLoading).toBe(false)
  })

  it.each([
    ['the first load answers first', true],
    ['the first load answers last', false],
  ])('a tab return during the first load, and %s: the refresh stands and loading ends', async (_order, firstAnswersFirst) => {
    const first = held<Response>()
    const second = held<Response>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const view = mountHook()
    await flush()
    expect(view.result.current.isLoading).toBe(true)
    await tabReturn()

    if (firstAnswersFirst) {
      await release(first, answer(LAB_TECHNICIAN))
      await release(second, answer(DOCTOR))
    } else {
      await release(second, answer(DOCTOR))
      await release(first, answer(LAB_TECHNICIAN))
    }

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.error).toBeNull()
  })

  it('an older answer does not end the loading state of an explicit refetch that came after it', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const background = held<Response>()
    const explicit = held<Response>()
    fetchMock.mockReturnValueOnce(background.promise).mockReturnValueOnce(explicit.promise)
    await tabReturn() // a refresh is waiting for the server
    await act(async () => {
      void view.result.current.refetch() // and then someone presses refresh
    })
    await flush()
    expect(view.result.current.isLoading).toBe(true)

    await release(background, answer(LAB_TECHNICIAN))

    expect(view.result.current.isLoading).toBe(true) // still waiting for ITS answer
    expect(view.result.current.roleId).toBe('receptionist') // and the older answer did not land
    await release(explicit, answer(DOCTOR))
    expect(view.result.current.isLoading).toBe(false)
    expect(view.result.current.roleId).toBe('doctor')
  })

  it('an older read of the session that finds nobody does not override a newer answer', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const olderSession = held<unknown>()
    getSession.mockReturnValueOnce(olderSession.promise)
    await tabReturn() // the first refresh is still asking who is signed in
    serverSays(answer(DOCTOR))
    await tabReturn() // the second one gets its answer
    expect(view.result.current.roleId).toBe('doctor')

    await release(olderSession, { data: null, error: null })

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.isLoading).toBe(false)
  })

  it('an older failure does not override a newer answer either', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const first = held<Response>()
    fetchMock.mockReturnValueOnce(first.promise)
    await tabReturn()
    serverSays(answer(DOCTOR))
    await tabReturn()

    await release(first, refused(500))

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })

  it('an older explicit refetch that fails after a newer refresh has answered changes nothing', async () => {
    const view = await mountLoaded(RECEPTIONIST)
    const explicit = held<Response>()
    fetchMock.mockReturnValueOnce(explicit.promise)
    await act(async () => {
      void view.result.current.refetch()
    })
    await flush()
    expect(view.result.current.isLoading).toBe(true)
    serverSays(answer(DOCTOR))
    await tabReturn() // the tab comes back, and its refresh gets through first
    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.isLoading).toBe(false)

    await release(explicit, refused(500)) // the older refetch fails only now

    expect(view.result.current.roleId).toBe('doctor')
    expect(view.result.current.error).toBeNull()
    expect(view.result.current.isLoading).toBe(false)
  })
})

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────
// The point of it all: what a person has typed on a page survives the tab return.

/** A form with state of its own, as the pages' dialogs have. */
function NoteForm() {
  const [note, setNote] = useState('')
  return <input aria-label="Note" value={note} onChange={(event) => setNote(event.target.value)} />
}

/** The shape of `appointments/pages/index.tsx` and its neighbours: the whole page is withheld while "loading". */
function GatedPage() {
  const { isLoading } = usePermissions()
  if (isLoading) return null
  return <NoteForm />
}

/** The shared guard, as every page that wraps a section in it uses it. */
function GuardedPage() {
  return (
    <PermissionGuard module="patients" action="read">
      <NoteForm />
    </PermissionGuard>
  )
}

describe.each([
  ['a page that returns null while isLoading', GatedPage],
  ['the shared PermissionGuard', GuardedPage],
])('%s', (_name, Page) => {
  async function openAndType() {
    serverSays(answer(RECEPTIONIST))
    render(<Page />)
    const box = await screen.findByRole('textbox', { name: 'Note' })
    await userEvent.setup().type(box, 'Bring your X-rays')
    expect(box).toHaveValue('Bring your X-rays')
    return box
  }

  it('keeps the same form, with what was typed in it, when the tab comes back', async () => {
    const box = await openAndType()
    serverSays(answer(RECEPTIONIST))

    await tabReturn()

    expect(fetchMock).toHaveBeenCalledTimes(2) // the permissions were read again
    const after = screen.getByRole('textbox', { name: 'Note' })
    expect(after).toBe(box) // not a new one
    expect(after).toHaveValue('Bring your X-rays')
  })

  it('keeps it when the refresh of the permissions fails, too', async () => {
    const box = await openAndType()
    networkDown()

    await tabReturn()

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const after = screen.getByRole('textbox', { name: 'Note' })
    expect(after).toBe(box)
    expect(after).toHaveValue('Bring your X-rays')
  })

  it('keeps it through several tab returns in a row', async () => {
    const box = await openAndType()

    for (let i = 0; i < 3; i++) {
      serverSays(answer(RECEPTIONIST))
      await tabReturn()
    }

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(screen.getByRole('textbox', { name: 'Note' })).toBe(box)
    expect(box).toHaveValue('Bring your X-rays')
  })
})

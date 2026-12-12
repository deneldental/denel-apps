/**
 * A page under the signed-in layout starts from the permissions the layout already read (the repeated
 * session check, found 2026-12-11).
 *
 * `DashboardLayout` reads the session and the permissions before it lets anyone in, and holds the answer in
 * `PermissionsProvider`. `usePermissions` (the hook 24 pages and the shared `PermissionGuard` use) then
 * read the session and the permissions AGAIN, one after the other, and the page drew nothing until that
 * second pair came back. The Overview, for one, waited for it before it asked for a single figure, so its
 * cards started two round trips late. Now the hook is seeded from what the layout holds: the page is
 * drawn at once, and the server is asked again only when what is held is old (a tab return always asks).
 *
 *  - held and fresh: nothing is asked;
 *  - held and old, or its age unknown: it is asked in the BACKGROUND (no loading flag, so no page unmounts
 *    its dialogs; the answer replaces the data; a failure keeps what is held and says nothing);
 *  - nothing held (no layout above: a screen outside it, a test): the first answer blocks, as it always did
 *    (`use-permissions-tab-return.test.tsx` pins that path).
 *
 * `authClient.getSession` and `fetch` are mocked, and answer on a LATER turn of the event loop, as a network
 * does, so a loading flag raised and lowered in one breath cannot hide from React.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({ authClient: { getSession: vi.fn() } }))

import { authClient } from '@/lib/auth-client'
import {
  notePermissionsRead,
  type PermissionsPayload,
  PermissionsProvider,
  permissionsReadWithin,
} from '@/lib/permissions-context'
import { usePermissions } from '@/shared/hooks/use-permissions'

const HOOK_LOG = '[usePermissions] Error:'
const getSession = vi.mocked(authClient.getSession) as unknown as ReturnType<typeof vi.fn>
const fetchMock = vi.fn()
let errorSpy: MockInstance<typeof console.error>

const RECEPTIONIST: PermissionsPayload = {
  roleId: 'receptionist',
  roleName: 'Receptionist',
  isAdmin: false,
  scopes: ['portal'],
  accessibleModules: ['dashboard', 'patients'],
  permissions: { patients: ['read', 'create'] },
}
const DOCTOR_ANSWER = {
  roleId: 'doctor',
  roleName: 'Doctor',
  isAdmin: false,
  permissions: { patients: ['read'], medical_records: ['read'] },
  menuItems: [],
}

const OLD = 10 * 60_000

/** What the layout hands down, as the real provider does. */
const under = (payload: PermissionsPayload | null) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <PermissionsProvider value={payload}>{children}</PermissionsProvider>
  }

/** A call that answers on a later turn of the event loop, never in the same breath as its caller. */
const later = <T,>(outcome: () => T): Promise<T> =>
  new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(outcome())
      } catch (error) {
        reject(error)
      }
    }, 0)
  })

const sessionIsFine = () =>
  getSession.mockImplementation(() =>
    later(() => ({ data: { user: { id: 'login-1' } }, error: null }))
  )
const serverSays = (data: unknown) =>
  fetchMock.mockImplementation(() =>
    later(
      () => ({ ok: true, status: 200, json: async () => ({ success: true, data }) }) as Response
    )
  )
const serverFails = () =>
  fetchMock.mockImplementation(() =>
    later(() => ({ ok: false, status: 500, json: async () => ({}) }) as Response)
  )

/** The hook, recording what it returned on EVERY render. */
function mountHook(payload: PermissionsPayload | null) {
  const renders: Array<{ isLoading: boolean; roleId: string | null; error: string | null }> = []
  const view = renderHook(
    () => {
      const value = usePermissions()
      renders.push({ isLoading: value.isLoading, roleId: value.roleId, error: value.error })
      return value
    },
    { wrapper: under(payload) }
  )
  return { ...view, renders }
}

/** Let everything the mocks were asked to answer be answered, and what it caused be drawn. */
const flush = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)))

beforeEach(() => {
  notePermissionsRead(0)
  getSession.mockReset()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  const strays = errorSpy.mock.calls.filter(([first]) => first !== HOOK_LOG)
  errorSpy.mockRestore()
  vi.unstubAllGlobals()
  expect(strays).toEqual([])
})

describe('usePermissions under the signed-in layout — what is held and fresh', () => {
  it('is loaded on the very first render, with what the layout read', () => {
    notePermissionsRead()

    const { renders } = mountHook(RECEPTIONIST)

    expect(renders[0]).toEqual({ isLoading: false, roleId: 'receptionist', error: null })
    // Never loading, at any render: a page that returns null while loading draws on its first frame.
    expect(renders.every((r) => r.isLoading === false)).toBe(true)
  })

  it('answers hasPermission, canAccess, roleName and isAdmin from the held payload', () => {
    notePermissionsRead()

    const { result } = mountHook(RECEPTIONIST)

    expect(result.current.hasPermission('patients', 'create')).toBe(true)
    expect(result.current.hasPermission('patients', 'delete')).toBe(false)
    expect(result.current.canAccess('patients')).toBe(true)
    expect(result.current.canAccess('payments')).toBe(false)
    expect(result.current.roleId).toBe('receptionist')
    expect(result.current.roleName).toBe('Receptionist')
    expect(result.current.isAdmin).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('lets an administrator through everything, as the held payload says', () => {
    notePermissionsRead()

    const { result } = mountHook({
      ...RECEPTIONIST,
      roleId: 'admin',
      roleName: 'Administrator',
      isAdmin: true,
      permissions: {},
    })

    expect(result.current.isAdmin).toBe(true)
    expect(result.current.hasPermission('anything', 'delete')).toBe(true)
  })

  it('keeps a person with no role as null, not as an empty string', () => {
    notePermissionsRead()

    const { result } = mountHook({ ...RECEPTIONIST, roleId: null, roleName: null })

    expect(result.current.roleId).toBeNull()
    expect(result.current.roleName).toBeNull()
  })

  it('asks the server for nothing: not the session, not the permissions', async () => {
    notePermissionsRead()
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)

    mountHook(RECEPTIONIST)
    await flush()

    expect(getSession).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lets a page that returns null while loading draw on its first frame', () => {
    notePermissionsRead()
    function Page() {
      const { isLoading, hasPermission } = usePermissions()
      if (isLoading) return null
      return <div>{hasPermission('patients', 'create') ? 'can register patients' : 'cannot'}</div>
    }

    render(
      <PermissionsProvider value={RECEPTIONIST}>
        <Page />
      </PermissionsProvider>
    )

    // No await: it is on screen after the first render, not after a round trip.
    expect(screen.getByText('can register patients')).toBeInTheDocument()
  })
})

describe('usePermissions under the signed-in layout — what is held but old', () => {
  it.each([
    ['older than the window', () => notePermissionsRead(Date.now() - OLD)],
    ['of an age nobody noted', () => notePermissionsRead(0)],
  ])('asks again in the background when what it holds is %s, and draws from what it holds meanwhile', async (_label, setClock) => {
    setClock()
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)

    const { result, renders } = mountHook(RECEPTIONIST)

    // At once: the held permissions, not loading.
    expect(renders[0]).toEqual({ isLoading: false, roleId: 'receptionist', error: null })

    await waitFor(() => expect(result.current.roleId).toBe('doctor'))
    expect(result.current.hasPermission('medical_records', 'read')).toBe(true)
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // The refresh never raised the flag: no page gated on it unmounted anything.
    expect(renders.every((r) => r.isLoading === false)).toBe(true)
  })

  it('keeps what the layout read, and says nothing, when the background read fails', async () => {
    notePermissionsRead(Date.now() - OLD)
    sessionIsFine()
    serverFails()

    const { result, renders } = mountHook(RECEPTIONIST)
    // The failure is logged (the afterEach above allows only this line), never shown. Waiting for it is waiting
    // for the read to have FAILED: a fixed pause is too short when the machine is busy.
    await waitFor(() => expect(errorSpy).toHaveBeenCalledWith(HOOK_LOG, expect.any(Error)))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.current.roleId).toBe('receptionist')
    expect(result.current.hasPermission('patients', 'create')).toBe(true)
    expect(result.current.error).toBeNull()
    expect(renders.every((r) => r.isLoading === false && r.error === null)).toBe(true)
  })

  it('notes its own successful read, so the next page opened within the window asks nothing', async () => {
    notePermissionsRead(Date.now() - OLD)
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)
    expect(permissionsReadWithin(60_000)).toBe(false)

    const first = mountHook(RECEPTIONIST)
    await waitFor(() => expect(first.result.current.roleId).toBe('doctor'))
    expect(permissionsReadWithin(60_000)).toBe(true)
    first.unmount()

    getSession.mockClear()
    fetchMock.mockClear()
    mountHook(RECEPTIONIST)
    await flush()

    expect(getSession).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('usePermissions under the signed-in layout — what still works as before', () => {
  it('re-reads on a tab return, in the background, and replaces the data', async () => {
    notePermissionsRead()
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)
    const { result, renders } = mountHook(RECEPTIONIST)
    expect(fetchMock).not.toHaveBeenCalled()

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await waitFor(() => expect(result.current.roleId).toBe('doctor'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(renders.every((r) => r.isLoading === false)).toBe(true)
  })

  it('refetch() is a foreground read: it raises the flag and replaces the data', async () => {
    notePermissionsRead()
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)
    const { result, renders } = mountHook(RECEPTIONIST)

    await act(async () => {
      void result.current.refetch()
    })

    await waitFor(() => expect(result.current.roleId).toBe('doctor'))
    expect(renders.some((r) => r.isLoading === true)).toBe(true)
    expect(result.current.isLoading).toBe(false)
  })
})

describe('usePermissions with no layout above it — nothing is held', () => {
  it('loads as it always did: the first answer blocks, then arrives', async () => {
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)

    const { result, renders } = mountHook(null)

    expect(renders[0]?.isLoading).toBe(true)
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.roleId).toBe('doctor')
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a successful first read notes the clock too', async () => {
    sessionIsFine()
    serverSays(DOCTOR_ANSWER)

    const { result } = mountHook(null)
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    expect(permissionsReadWithin(60_000)).toBe(true)
  })
})

describe('the freshness clock', () => {
  it('says nothing was read until something is noted', () => {
    expect(permissionsReadWithin(60_000)).toBe(false)
  })

  it('is fresh just after a read and old after the window', () => {
    const now = Date.now()
    notePermissionsRead(now)
    expect(permissionsReadWithin(60_000, now + 59_999)).toBe(true)
    expect(permissionsReadWithin(60_000, now + 60_000)).toBe(false)
  })

  it('a clock reading from the future (a changed system clock) is not "fresh forever"', () => {
    const now = Date.now()
    notePermissionsRead(now + 3_600_000)
    expect(permissionsReadWithin(60_000, now)).toBe(false)
  })
})

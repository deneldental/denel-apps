/**
 * The Overview greets the person from what the layout already knows (the repeated session check, found
 * 2026-12-11).
 *
 * `DashboardLayout` reads the session before it lets anyone in. The three Overview screens (administrator,
 * receptionist, doctor) then read it AGAIN, only to find the person's name for "Welcome back, Ama": one more
 * `get-session` on every landing, and a greeting that arrived a round trip late ("Welcome back" first, the
 * name a moment after). The layout now hands the person down (`SessionUserProvider`) and `useSessionUser`
 * reads it, so the greeting is whole on the first render and nothing is asked.
 *
 * With no layout above (a test, a screen outside it) the hook asks once, as the screens always did, so those
 * keep working. Only the Overview screens use it: the profile page reads the session for its own purpose and
 * wants a fresh answer.
 */
import { renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({ authClient: { getSession: vi.fn() } }))

import { DoctorDashboardContent } from '@/features/dashboard/components/doctor-dashboard-content'
import { authClient } from '@/lib/auth-client'
import {
  greetingNameOf,
  reportAuthorOf,
  SessionUserProvider,
  useSessionUser,
} from '@/lib/session-user-context'
import { renderWithRouter } from './_test-utils'

const getSession = vi.mocked(authClient.getSession) as unknown as ReturnType<typeof vi.fn>

const AMA = { id: 'u1', name: 'Ama Mensah', email: 'ama@clinic.test', roleId: 'doctor' }

const under = (user: typeof AMA | null) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <SessionUserProvider value={user}>{children}</SessionUserProvider>
  }

/** A call that answers on a later turn of the event loop, as a network does. */
const later = <T,>(value: T): Promise<T> =>
  new Promise((resolve) => {
    setTimeout(() => resolve(value), 0)
  })

beforeEach(() => {
  getSession.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useSessionUser under the signed-in layout', () => {
  it('returns the person the layout read on the very first render, and asks nothing', async () => {
    getSession.mockImplementation(() => later({ data: { user: { name: 'Someone Else' } } }))
    const seen: Array<string | null | undefined> = []

    renderHook(
      () => {
        const user = useSessionUser()
        seen.push(user?.name)
        return user
      },
      { wrapper: under(AMA) }
    )

    expect(seen[0]).toBe('Ama Mensah')
    // Give a stray request every chance to happen before saying it did not.
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(getSession).not.toHaveBeenCalled()
    expect(seen.every((name) => name === 'Ama Mensah')).toBe(true)
  })
})

describe('useSessionUser with no layout above it', () => {
  it('asks once and returns who the session names', async () => {
    getSession.mockImplementation(() => later({ data: { user: AMA }, error: null }))

    const { result } = renderHook(() => useSessionUser())

    expect(result.current).toBeNull()
    await waitFor(() => expect(result.current?.name).toBe('Ama Mensah'))
    expect(getSession).toHaveBeenCalledTimes(1)
  })

  it('stays null when the session names no one', async () => {
    getSession.mockImplementation(() => later({ data: null, error: null }))

    const { result } = renderHook(() => useSessionUser())
    await waitFor(() => expect(getSession).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 30))

    expect(result.current).toBeNull()
  })

  it('stays null, and leaves no unhandled rejection behind, when the read fails', async () => {
    getSession.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')))
    // The browser reports an unhandled rejection to the console (and the app's global handler to its error
    // tracker); Node reports it a turn after the promise settles. This is where it would show.
    const unhandled: unknown[] = []
    const record = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', record)

    try {
      const { result } = renderHook(() => useSessionUser())
      await waitFor(() => expect(getSession).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(result.current).toBeNull()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', record)
    }
  })
})

describe('the doctor’s Overview greeting', () => {
  const card = (
    <DoctorDashboardContent stats={null} upcomingAppointments={[]} recentMedicalRecords={[]} />
  )

  it('is whole on the first render under the layout, with no read of the session', async () => {
    getSession.mockImplementation(() => later({ data: { user: { name: 'Someone Else' } } }))

    renderWithRouter(<SessionUserProvider value={AMA}>{card}</SessionUserProvider>)

    // No await: the name is there after the first render, not a round trip later.
    expect(screen.getByRole('heading', { name: /welcome back, ama/i })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(getSession).not.toHaveBeenCalled()
  })

  it('still finds the name for itself when there is no layout above it', async () => {
    getSession.mockImplementation(() => later({ data: { user: AMA }, error: null }))

    renderWithRouter(card)

    expect(await screen.findByRole('heading', { name: /welcome back, ama/i })).toBeInTheDocument()
    expect(getSession).toHaveBeenCalledTimes(1)
  })
})

describe('greetingNameOf', () => {
  it.each([
    ['the first word of the name', { name: 'Ama Mensah' }, 'Ama'],
    ['a one-word name as it is', { name: 'Ama' }, 'Ama'],
    ['nothing when the name is empty', { name: '' }, ''],
    ['nothing when there is no name', { email: 'ama@clinic.test' }, ''],
    ['nothing when the name is null', { name: null }, ''],
  ])('is %s', (_label, user, expected) => {
    expect(greetingNameOf(user)).toBe(expected)
  })

  it('is nothing when nobody is known yet', () => {
    expect(greetingNameOf(null)).toBe('')
  })
})

describe('reportAuthorOf', () => {
  it.each([
    ['the name when there is one', { name: 'Ama Mensah', email: 'ama@clinic.test' }, 'Ama Mensah'],
    ['the e-mail when there is no name', { name: '', email: 'ama@clinic.test' }, 'ama@clinic.test'],
    [
      'the e-mail when the name is null',
      { name: null, email: 'ama@clinic.test' },
      'ama@clinic.test',
    ],
    ['"Unknown User" when there is neither', {}, 'Unknown User'],
  ])('is %s', (_label, user, expected) => {
    expect(reportAuthorOf(user)).toBe(expected)
  })

  it('is "Unknown User" when nobody is known yet', () => {
    expect(reportAuthorOf(null)).toBe('Unknown User')
  })
})

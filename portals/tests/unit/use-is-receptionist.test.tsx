/**
 * Task 8.18 (P2-130) — who "the receptionist" is, decided in ONE place.
 *
 * The Overview chooses the receptionist's layout by her ROLE (`roleId === 'receptionist'`, and not an
 * administrator), and the in-clinic bell (`AppointmentAlertMonitor`) is for the same person and nobody
 * else: "Only Reception, the front desk prepares for arrivals". Both ask `isReceptionistRole`, so one
 * test serves both. The hook is the rule over the permissions the signed-in layout already holds
 * (`PermissionsProvider`, read once when the layout loads: no second read of its own, no flicker on every
 * refocus), and it fails closed: until that payload has arrived nobody is the receptionist.
 */
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** What `PermissionsProvider` holds: `null` until the layout has loaded the person's permissions. */
type Payload = {
  isAdmin: boolean
  roleId?: string | null
  scopes: string[]
  accessibleModules: string[]
} | null
const session = vi.hoisted(() => ({ payload: null as Payload }))
vi.mock('@/lib/permissions-context', () => ({ usePermissions: () => session.payload }))
// The fetching hook is not the bell's: reading permissions through it would be a second read, on every
// mount and every refocus. Nothing here may call it.
const fetching = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => {
    fetching.calls += 1
    throw new Error('the bell must not read permissions through the fetching hook')
  },
}))

import { isReceptionistRole, useIsReceptionist } from '@/shared/hooks/use-is-receptionist'
import { readPortalSource, withoutComments } from './_source-scan'

const payloadOf = (roleId: string | null | undefined, isAdmin = false): Payload => ({
  isAdmin,
  roleId,
  scopes: ['portal'],
  accessibleModules: [],
})

beforeEach(() => {
  session.payload = null
  fetching.calls = 0
})

describe('isReceptionistRole', () => {
  it('is the receptionist role and nobody else', () => {
    expect(isReceptionistRole({ isAdmin: false, roleId: 'receptionist' })).toBe(true)
    for (const roleId of [
      'doctor',
      'lab_technician',
      'staff',
      'hr_admin',
      'front_desk_lead',
      null,
    ]) {
      expect(isReceptionistRole({ isAdmin: false, roleId }), String(roleId)).toBe(false)
    }
  })

  it('an administrator is never the receptionist, even holding her role', () => {
    expect(isReceptionistRole({ isAdmin: true, roleId: 'receptionist' })).toBe(false)
    expect(isReceptionistRole({ isAdmin: true, roleId: 'admin' })).toBe(false)
  })
})

describe('useIsReceptionist', () => {
  it('says so for the receptionist once the layout holds her permissions', () => {
    session.payload = payloadOf('receptionist')

    const { result } = renderHook(() => useIsReceptionist())

    expect(result.current).toEqual({ isReceptionist: true, isLoading: false })
  })

  it('says no for an administrator, a doctor, a custom role and a payload with no role', () => {
    for (const who of [
      payloadOf('admin', true),
      // An administrator who also holds the receptionist role is not the receptionist.
      payloadOf('receptionist', true),
      payloadOf('doctor'),
      payloadOf('front_desk_lead'),
      payloadOf(null),
      payloadOf(undefined),
    ]) {
      session.payload = who
      const { result } = renderHook(() => useIsReceptionist())
      expect(result.current, JSON.stringify(who)).toEqual({
        isReceptionist: false,
        isLoading: false,
      })
    }
  })

  it('fails closed until the layout’s payload has arrived', () => {
    session.payload = null

    const { result } = renderHook(() => useIsReceptionist())

    expect(result.current).toEqual({ isReceptionist: false, isLoading: true })
  })

  it('follows the payload when it arrives', () => {
    session.payload = null
    const { result, rerender } = renderHook(() => useIsReceptionist())
    expect(result.current.isReceptionist).toBe(false)

    session.payload = payloadOf('receptionist')
    rerender()

    expect(result.current).toEqual({ isReceptionist: true, isLoading: false })
  })

  it('reads the layout’s payload and makes no read of its own', () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      session.payload = payloadOf('receptionist')
      renderHook(() => useIsReceptionist())
      session.payload = null
      renderHook(() => useIsReceptionist())

      expect(fetching.calls).toBe(0)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

// The point of one rule is that nobody keeps a copy of it: the Overview and the bell would then disagree
// about who the receptionist is the day one of them is changed.
describe('one rule, two askers', () => {
  const code = (path: string) => withoutComments(readPortalSource(path))
  const PAGE = 'features/dashboard/pages/index.tsx'
  const BELL = 'features/appointments/components/appointment-alert-monitor.tsx'

  it('the Overview asks the shared rule and the bell asks the shared hook', () => {
    expect(code(PAGE)).toMatch(/isReceptionistRole\(/)
    expect(code(BELL)).toMatch(/useIsReceptionist\(/)
  })

  it('neither keeps a copy of the role test', () => {
    for (const path of [PAGE, BELL]) expect(code(path), path).not.toMatch(/['"]receptionist['"]/)
  })

  it('the hook reads the layout’s payload, not the fetching permissions hook', () => {
    const hook = code('shared/hooks/use-is-receptionist.ts')

    expect(hook).toMatch(/@\/lib\/permissions-context/)
    expect(hook).not.toMatch(/shared\/hooks\/use-permissions/)
  })
})

/**
 * My profile in the HR app (Task 4.7): "Where you're signed in" and "Sign out my other devices".
 *
 * The HR app has no DOM tests, so the page only wires the shared `SignedInDevices` block (tested
 * through the portal's page, portals/tests/unit/profile-signed-in-devices.test.tsx) to these two
 * calls; the source guard portals/tests/unit/profile-signed-in-devices-source.test.ts keeps this
 * file and its hook identical to the portal's. What is pinned here, in Node: the paths the HR app
 * calls — with no id and no body, so there is nothing that could point at someone else — and what
 * it makes of the answers.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), delete: vi.fn() } }))

import { getOwnSessions, signOutOtherDevices } from '@/features/profile/own-sessions'
import { api } from '@/lib/api-client'

const get = vi.mocked(api.get)
const remove = vi.mocked(api.delete)

const THIS_ONE = {
  id: 'sess-this-0000000000000001',
  app: 'hr',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0 Safari/537.36',
  ipAddress: '41.66.10.20',
  createdAt: '2026-10-29T08:00:00.000Z',
  lastActiveAt: '2026-10-29T09:30:00.000Z',
  expiresAt: '2026-11-05T09:30:00.000Z',
  isCurrent: true,
}

beforeEach(() => {
  get.mockReset()
  remove.mockReset()
})

describe('getOwnSessions', () => {
  it('asks for your own list, with no id', async () => {
    get.mockResolvedValue({ success: true, data: { sessions: [THIS_ONE], currentKnown: true } })

    const list = await getOwnSessions()

    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith('/api/profile/sessions')
    expect(list).toEqual({
      sessions: [
        {
          id: THIS_ONE.id,
          app: 'hr',
          userAgent: THIS_ONE.userAgent,
          createdAt: THIS_ONE.createdAt,
          lastActiveAt: THIS_ONE.lastActiveAt,
          isCurrent: true,
        },
      ],
      currentKnown: true,
    })
  })

  it('no list when it could not be loaded, whatever went wrong', async () => {
    get.mockResolvedValue({ success: false, error: 'Request cancelled or timed out' })
    expect(await getOwnSessions()).toBeNull()

    get.mockRejectedValue(new Error('network down'))
    expect(await getOwnSessions()).toBeNull()
  })
})

describe('signOutOtherDevices', () => {
  it('sends one DELETE to /others, with no id and no body', async () => {
    remove.mockResolvedValue({ success: true, data: { sessionsEnded: 2 } })

    expect(await signOutOtherDevices()).toEqual({ ok: true, sessionsEnded: 2 })
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove.mock.calls[0]).toEqual(['/api/profile/sessions/others'])
  })

  it('a refusal keeps its code; anything else that fails is a failure without one', async () => {
    remove.mockResolvedValue({
      success: false,
      code: 'CURRENT_SESSION_UNKNOWN',
      error: 'Could not tell which session you are using now',
    })
    expect(await signOutOtherDevices()).toEqual({ ok: false, code: 'CURRENT_SESSION_UNKNOWN' })

    remove.mockRejectedValue(new Error('network down'))
    expect(await signOutOtherDevices()).toEqual({ ok: false, code: null })
  })
})

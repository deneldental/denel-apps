/**
 * `sendPushToUsers` (lib/push.ts) sends nothing to a login that is suspended (audit sec-8).
 *
 * Push subscriptions are not removed when a login is suspended (deactivating staff, deactivating a
 * specialist, offboarding), so a person who had been cut off kept receiving every task, memo and
 * request notification on their phone. The sender is the one place every caller passes through
 * (tasks, memos, requests, the generic /api/push/send), so it is the net: one query joins the
 * subscriptions to their login and drops the ones whose login `isAccountDisabled` (a ban that has
 * not run out). Cleaning the subscriptions up at suspension time is another file's job.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  selects: 0,
  sendNotification: vi.fn(async () => {}),
}))

vi.mock('web-push', () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: state.sendNotification },
}))
vi.mock('../../src/lib/logger', () => ({ logError: vi.fn() }))
vi.mock('../../src/db', () => ({
  getDb: () => {
    const b = {
      from: () => b,
      innerJoin: () => b,
      leftJoin: () => b,
      where: () => b,
      // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
      then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
        return Promise.resolve(state.rows).then(resolve, reject)
      },
    }
    return {
      select: () => {
        state.selects++
        return b
      },
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
      delete: () => ({ where: () => Promise.resolve() }),
    }
  },
}))

import { sendPushToUsers } from '../../src/lib/push'

const sub = (id: string, userId: string) => ({
  id,
  userId,
  patientId: null,
  endpoint: `https://push.example/${id}`,
  p256dh: 'p256dh',
  auth: 'auth',
  userAgent: null,
  createdAt: new Date(),
  lastUsedAt: new Date(),
})
/** What the joined query returns for one subscription: the row and its login's ban columns. */
const joined = (
  id: string,
  userId: string,
  login: { banned?: boolean | null; banExpires?: Date | null } = {}
) => ({ sub: sub(id, userId), banned: login.banned ?? false, banExpires: login.banExpires ?? null })

const HOUR = 60 * 60 * 1000

beforeEach(() => {
  vi.stubEnv('VAPID_PUBLIC_KEY', 'public')
  vi.stubEnv('VAPID_PRIVATE_KEY', 'private')
  vi.stubEnv('DATABASE_URL', 'postgresql://unit@127.0.0.1:9/u')
  state.rows = []
  state.selects = 0
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

const endpointsSent = () =>
  (state.sendNotification.mock.calls as unknown as Array<[{ endpoint: string }]>).map(
    ([target]) => target.endpoint
  )

describe('sendPushToUsers and a suspended login', () => {
  it('control: an active login receives the notification', async () => {
    state.rows = [joined('s1', 'user-1')]

    const result = await sendPushToUsers(['user-1'], { title: 'New task', body: 'Wipe the chairs' })

    expect(endpointsSent()).toEqual(['https://push.example/s1'])
    expect(result).toMatchObject({ sent: 1, attempted: 1, configured: true })
  })

  it("a banned login's subscriptions are not sent to", async () => {
    state.rows = [joined('s1', 'user-1', { banned: true })]

    const result = await sendPushToUsers(['user-1'], { title: 'New task' })

    expect(state.sendNotification).not.toHaveBeenCalled()
    expect(result).toMatchObject({ sent: 0, attempted: 0 })
  })

  it('a ban that has not run out yet still holds; one that has run out no longer does', async () => {
    state.rows = [
      joined('future', 'user-1', { banned: true, banExpires: new Date(Date.now() + HOUR) }),
      joined('lapsed', 'user-2', { banned: true, banExpires: new Date(Date.now() - HOUR) }),
    ]

    await sendPushToUsers(['user-1', 'user-2'], { title: 'Memo' })

    expect(endpointsSent()).toEqual(['https://push.example/lapsed'])
  })

  it('in a mixed batch only the people who are not suspended are sent to, in ONE query', async () => {
    state.rows = [
      joined('a', 'user-1'),
      joined('b', 'user-2', { banned: true }),
      joined('c', 'user-3'),
      joined('d', 'user-2', { banned: true }),
    ]

    const result = await sendPushToUsers(['user-1', 'user-2', 'user-3'], { title: 'Memo' })

    expect(endpointsSent()).toEqual(['https://push.example/a', 'https://push.example/c'])
    expect(result).toMatchObject({ sent: 2, attempted: 2 })
    expect(state.selects).toBe(1)
  })

  it('a login with no subscription at all is no error', async () => {
    state.rows = []

    const result = await sendPushToUsers(['user-1'], { title: 'Memo' })

    expect(result).toMatchObject({ sent: 0, attempted: 0, configured: true })
  })

  it('still sends nothing, and reads nothing, for an empty list or an untitled payload', async () => {
    await sendPushToUsers([], { title: 'Memo' })
    await sendPushToUsers(['user-1'], { title: '' })

    expect(state.selects).toBe(0)
    expect(state.sendNotification).not.toHaveBeenCalled()
  })
})

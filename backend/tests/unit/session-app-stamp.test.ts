/**
 * P1-25 — every new Better Auth session is stamped with the app it belongs to (migration 0237's
 * `session.appScope`), so the staff page's Sessions tab can say "Portal", "HR app" or "Team app".
 *
 * auth.ts builds one Better Auth instance per cookie prefix (`getAuth`), and the app exists only as
 * that prefix. So the stamp comes from the instance itself — a `session.create.before` database
 * hook closed over its own prefix — not from the headers of whatever request is creating the
 * session. These read the hook and the session field off the real instances `getAuth` builds; the
 * hook is called directly, so nothing reaches a database (the address below is never dialled).
 *
 * The real-database proof (a sign-in through the portal and the HR app stores `portal` and `hr`) is
 * tests/integration/staff-sessions.test.ts.
 */
import { Hono } from 'hono'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

type GetAuth = typeof import('../../src/auth').getAuth
let getAuth: GetAuth

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgresql://unit:unit@127.0.0.1:9/unit')
  vi.stubEnv('BETTER_AUTH_SECRET', 'unit-test-secret-that-is-at-least-32-characters')
  vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:3000')
  getAuth = (await import('../../src/auth')).getAuth
}, 120_000)

type Hook = (session: Record<string, unknown>, context: unknown) => Promise<unknown>

/** The instance a request from `appId` gets, and what its session hook and fields say. */
async function instanceFor(appId: string | null) {
  const app = new Hono<HonoEnv>()
  let seen: ReturnType<GetAuth> | null = null
  app.get('/probe', (c) => {
    seen = getAuth(c)
    return c.json({ ok: true })
  })
  await app.request('/probe', { headers: appId ? { 'X-App-Id': appId } : {} })
  if (!seen) throw new Error('no instance was built')
  const options = (seen as ReturnType<GetAuth>).options as unknown as {
    databaseHooks?: { session?: { create?: { before?: Hook } } }
    session?: { additionalFields?: Record<string, { type?: string; input?: boolean }> }
  }
  return {
    stamp: options.databaseHooks?.session?.create?.before,
    field: options.session?.additionalFields?.appScope,
  }
}

const SESSION = { id: 's-1', userId: 'user-ama', token: 'tok', expiresAt: new Date() }

describe('a new session records its app', () => {
  it.each([
    ['portal', 'portal'],
    ['hr', 'hr'],
    ['reports', 'reports'],
    ['patient', 'patient'],
    ['pwa', 'pwa'],
    [null, 'pwa'],
  ])('a session made by the %s instance is stamped %s', async (appId, expected) => {
    const { stamp } = await instanceFor(appId)
    expect(typeof stamp).toBe('function')
    expect(await stamp?.({ ...SESSION }, null)).toEqual({ data: { appScope: expected } })
  })

  it('appScope is a session field Better Auth stores, and no client can set it', async () => {
    const { field } = await instanceFor('portal')
    expect(field).toMatchObject({ type: 'string', input: false })
  })
})

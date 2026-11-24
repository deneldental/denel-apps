/**
 * Task 8.20-B1 — the archived-patient guard (`archivedPatientGuard` in `lib/patient-visibility.ts`).
 *
 * The owner's rule: an archived patient is visible only to an Administrator. A request that names a patient
 * in its path (`/api/patients/:id`, `/api/payments/patient/:id`, …) or in the query of a list door
 * (`GET /api/appointments?patientId=`) is answered 404 "Patient not found" — the very body the patients route
 * gives a patient that does not exist, so nothing says "archived" — when that patient is archived and the
 * caller is not an Administrator. One global middleware, because Hono hands a global middleware no route
 * parameters: the doors are a table of paths (`PATIENT_DOORS`) and the guard reads the id out of the path.
 *
 * What this pins, on a tiny Hono app with a fake database and a fake session reader:
 *  - every door of the table, in every method, for every kind of non-administrator: 404 for an archived
 *    patient, served for an active one (after exactly ONE lookup, however many ids were named);
 *  - the spellings Postgres reads as the same uuid (capitals, braces, no hyphens, hyphens after any four
 *    digits): the lookup is on the canonical id, so a spelling is no way round;
 *  - a line terminator in the TAIL of a door (`%0A`, `%0D`, U+2028, U+2029, or one followed by more text) is
 *    no way round: `.` does not match one, so a door regex ending in `(?:/.*)?$` read no patient from
 *    `DELETE /api/patient-tags/patient/<archived>/<tag>%0A` while Hono still routed it (review I-1);
 *  - what it must leave alone: an Administrator (and NO lookup for one), nobody signed in (the route answers
 *    401), the kiosk, the patient app and the Team app's own routes, every path that names no patient (a
 *    list, a static segment, a visit's or a payment's own id, a public link), a key the door does not read;
 *  - it FAILS CLOSED: a lookup that cannot be made answers 500 and never serves the route unguarded;
 *  - it is registered once in app.ts, after the session, request-id and CSRF layers and before any route is
 *    mounted (review M-1).
 * The real app, real sessions and a real database are tests/integration/archived-patient-visibility.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  archived: new Set<string>(),
  asked: [] as Array<{ sql: string; params: unknown[]; limit: number }>,
  failWith: null as Error | null,
}))

vi.mock('../../src/lib/logger', () => ({ logError: vi.fn() }))
vi.mock('../../src/db', async () => {
  const { PgDialect } = await import('drizzle-orm/pg-core')
  const dialect = new PgDialect()
  // The one query the guard makes: patients where id in (…) and archived = true, limit 1.
  const db = {
    select: () => ({
      from: () => ({
        where: (condition: unknown) => ({
          limit: async (limit: number) => {
            const { sql, params } = dialect.sqlToQuery(condition as never)
            h.asked.push({ sql, params, limit })
            if (h.failWith) throw h.failWith
            return params.some((p) => h.archived.has(String(p))) ? [{ id: 'a-row' }] : []
          },
        }),
      }),
    }),
  }
  return { getDb: vi.fn(() => db) }
})

import { logError } from '../../src/lib/logger'
import { archivedPatientGuard, PATIENT_NOT_FOUND_MESSAGE } from '../../src/lib/patient-visibility'
import type { HonoEnv } from '../../src/lib/types'
import { BACKEND_SRC, withoutComments } from './_source-scan'

const ARCHIVED = '11111111-1111-4111-8111-111111111111'
const ACTIVE = '22222222-2222-4222-8222-222222222222'
const TAG = '33333333-3333-4333-8333-333333333333'

type Viewer = { id: string; roleId: string | null } | null
const getUser = vi.fn(async (): Promise<Viewer> => ({ id: 'u-1', roleId: 'receptionist' }))
const asRole = (roleId: string | null) => getUser.mockResolvedValue({ id: 'u-1', roleId })

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.use('/api/*', archivedPatientGuard(getUser))
  app.all('/api/*', (c) => c.json({ reached: true }))
  return app
}
const app = makeApp()

async function ask(path: string, method = 'GET') {
  const res = await app.request(path, { method })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

beforeEach(() => {
  h.archived.clear()
  h.archived.add(ARCHIVED)
  h.asked.length = 0
  h.failWith = null
  vi.mocked(logError).mockClear()
  getUser.mockClear()
  asRole('receptionist')
})

/**
 * Every door by hand, as an oracle independent of the guard's own table: the real route files are read by
 * tests/unit/patient-doors-are-reviewed.test.ts, which fails when a route names a patient and the guard
 * does not.
 */
const pathDoors = (id: string): string[] => [
  `/api/patients/${id}`,
  `/api/patients/${id}/summary`,
  `/api/patients/${id}/ledger`,
  `/api/patients/${id}/reset-pwa-devices`,
  `/api/patients/${id}/enable-pwa`,
  `/api/patients/${id}/archive`,
  `/api/patients/${id}/unarchive`,
  `/api/patients/${id}/permanent`,
  `/api/payments/patient/${id}`,
  `/api/payments/patient/${id}/credit`,
  `/api/invoices/patient/${id}`,
  `/api/invoices/patient/${id}/archived`,
  `/api/estimates/patient/${id}`,
  `/api/payment-plans/patient/${id}`,
  `/api/payment-plans/patient/${id}/archived`,
  `/api/treatment-plans/patient/${id}`,
  `/api/recare/patient/${id}`,
  `/api/patient-reminders/patient/${id}`,
  `/api/odontogram/patient/${id}`,
  `/api/perio-chart/patient/${id}`,
  `/api/xrays/patient/${id}`,
  `/api/xrays/share-links/patient/${id}`,
  `/api/medical-records/patient/${id}`,
  `/api/wallet/patient/${id}`,
  `/api/wallet/patient/${id}/credit`,
  `/api/wallet/patient/${id}/allocate`,
  `/api/patient-cases/patient/${id}`,
  `/api/patient-cases/patient/${id}/prescriptions`,
  `/api/patient-cases/patient/${id}/prescription-groups`,
  `/api/patient-cases/patient/${id}/prescription-stages`,
  `/api/patient-cases/patient/${id}/treatment-stages`,
  `/api/patient-statements/patient/${id}`,
  `/api/patient-tags/patient/${id}`,
  `/api/patient-tags/patient/${id}/${TAG}`,
  `/api/insurance/reconciliation/patient/${id}`,
  `/api/patient-media/photos/patient/${id}`,
  `/api/patient-media/documents/patient/${id}`,
  `/api/consent-forms/signed/patient/${id}`,
  `/api/patient-timeline/${id}`,
  `/api/ortho-consent/${id}/delete`,
  `/api/access-management/patients/${id}/sessions`,
  `/api/access-management/patients/${id}/revoke-pwa`,
  `/api/access-management/patients/${id}/revoke-sessions`,
]

const queryDoors = (id: string): string[] => [
  `/api/appointments?patientId=${id}`,
  `/api/labs/cases?patientId=${id}`,
  `/api/recare?patientId=${id}`,
  `/api/credit-notes?patientId=${id}`,
  `/api/insurance/reconciliation?patientId=${id}`,
  `/api/consent-forms/pending?patientId=${id}`,
  `/api/documents/instances?subjectId=${id}`,
  `/api/tax-calculations?patientId=${id}`,
]

/** Every spelling Postgres reads as the same uuid; a guard that compared text would be walked round. */
function spellings(id: string): Record<string, string> {
  const bare = id.replaceAll('-', '')
  return {
    'in capitals': id.toUpperCase(),
    'without hyphens': bare,
    'in braces': `{${id}}`,
    'in percent-encoded braces': `%7B${id}%7D`,
    'with a hyphen after every four digits': (bare.match(/.{4}/g) as string[]).join('-'),
  }
}

describe('an archived patient, for anyone but an Administrator', () => {
  it('every door that names the patient in its path answers 404 "Patient not found", and the route is never reached', async () => {
    for (const path of pathDoors(ARCHIVED)) {
      const { status, body } = await ask(path)
      expect(status, path).toBe(404)
      // Exactly the body routes/patients.ts gives a patient that does not exist: nothing says "archived".
      expect(body, path).toEqual({ error: 'Patient not found' })
    }
  })

  it('every list door that names the patient in its query answers the same', async () => {
    for (const path of queryDoors(ARCHIVED)) {
      const { status, body } = await ask(path)
      expect(status, path).toBe(404)
      expect(body, path).toEqual({ error: 'Patient not found' })
    }
  })

  it('whatever the method: a read, a write, a delete', async () => {
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of [
        `/api/patients/${ARCHIVED}`,
        `/api/payments/patient/${ARCHIVED}`,
        `/api/wallet/patient/${ARCHIVED}/credit`,
        `/api/appointments?patientId=${ARCHIVED}`,
      ]) {
        const res = await app.request(path, { method })
        expect(res.status, `${method} ${path}`).toBe(404)
      }
    }
  })

  it.each([
    ['a receptionist', 'receptionist'],
    ['a doctor', 'doctor'],
    ['a lab technician', 'lab_technician'],
    ['a member of staff', 'staff'],
    ['an HR administrator', 'hr_admin'],
    ['an external trainer', 'external_trainer'],
    ['a custom role', 'practice_manager'],
    ['a login with no role', null],
  ])('%s is refused', async (_who, roleId) => {
    asRole(roleId)
    const { status, body } = await ask(`/api/patients/${ARCHIVED}`)
    expect(status).toBe(404)
    expect(body).toEqual({ error: 'Patient not found' })
  })

  it('in every spelling Postgres reads as the same id, the lookup is on the canonical one', async () => {
    for (const [how, spelled] of Object.entries(spellings(ARCHIVED))) {
      for (const path of [
        `/api/patients/${spelled}`,
        `/api/payments/patient/${spelled}`,
        `/api/appointments?patientId=${spelled}`,
        `/api/documents/instances?subjectId=${spelled}`,
      ]) {
        h.asked.length = 0
        const { status } = await ask(path)
        expect(status, `${how}: ${path}`).toBe(404)
        // The database was asked about the id written one way, not about the text it was given.
        expect(h.asked[0].params, `${how}: ${path}`).toContain(ARCHIVED)
      }
    }
  })

  it('a trailing slash is no way round', async () => {
    // Hono's router is strict by default and answers its own plain-text 404 for a trailing slash, so the
    // guard's JSON 404 for an archived patient's id is a (visible, ACCEPTED) difference. The guard stays a
    // superset of the router on purpose: if strict routing is ever turned off, a guard that skipped trailing
    // slashes would be a bypass.
    expect((await ask(`/api/patients/${ARCHIVED}/`)).status).toBe(404)
    expect((await ask(`/api/payments/patient/${ARCHIVED}/`)).status).toBe(404)
  })

  it('names the archived one among several ids of a repeated query key, with ONE lookup', async () => {
    const { status } = await ask(`/api/appointments?patientId=${ACTIVE}&patientId=${ARCHIVED}`)
    expect(status).toBe(404)
    expect(h.asked).toHaveLength(1)
    expect(h.asked[0].params).toEqual(expect.arrayContaining([ACTIVE, ARCHIVED]))
  })
})

describe('a line terminator in the tail of a door is no way round (review I-1)', () => {
  // `.` does not match a line terminator, so a door regex that ended in `(?:/.*)?$` read NO patient from
  // `DELETE /api/patient-tags/patient/<archived>/<tag>%0A`, while Hono still routed the door (the tag is a
  // parameter and takes whatever follows it). The four terminators JavaScript knows, and one followed by
  // more text.
  const TERMINATORS: Record<string, string> = {
    'a line feed': '%0A',
    'a carriage return': '%0D',
    'a line separator (U+2028)': '%E2%80%A8',
    'a paragraph separator (U+2029)': '%E2%80%A9',
    'a line feed and more text': '%0Ax',
  }
  const PURE_TERMINATORS = Object.entries(TERMINATORS).filter(([how]) => !how.includes('more text'))

  /** One door of every family that takes a tail, with `end` on the tail. */
  const tailDoors = (id: string, end: string): Array<[string, string]> => [
    ['the patient-tags door the review found', `/api/patient-tags/patient/${id}/${TAG}${end}`],
    ['the record family', `/api/patients/${id}/summary${end}`],
    ['the record family, a tail of any kind', `/api/patients/${id}/${TAG}${end}`],
    ['a /patient/:id prefix', `/api/payments/patient/${id}/credit${end}`],
    ['a /patient/:id prefix, a tail of any kind', `/api/wallet/patient/${id}/${TAG}/${TAG}${end}`],
    ['the timeline', `/api/patient-timeline/${id}/${TAG}${end}`],
    ['ortho consent', `/api/ortho-consent/${id}/delete${end}`],
    ['patient app access', `/api/access-management/patients/${id}/sessions${end}`],
  ]

  it.each(
    Object.entries(TERMINATORS)
  )('%s: every family that takes a tail answers 404 for an archived patient', async (_how, end) => {
    for (const method of ['DELETE', 'GET']) {
      for (const [family, path] of tailDoors(ARCHIVED, end)) {
        const { status, body } = await ask(path, method)
        expect(status, `${method} ${family}: ${path}`).toBe(404)
        expect(body, `${method} ${family}: ${path}`).toEqual({ error: 'Patient not found' })
      }
    }
  })

  it.each(
    Object.entries(TERMINATORS)
  )('%s: the same doors for an active patient go on to the route after ONE lookup (the id was read)', async (_how, end) => {
    for (const [family, path] of tailDoors(ACTIVE, end)) {
      h.asked.length = 0
      const { status, body } = await ask(path, 'DELETE')
      expect(status, `${family}: ${path}`).toBe(200)
      expect(body, family).toEqual({ reached: true })
      expect(h.asked, `${family}: ${path}`).toHaveLength(1)
      expect(h.asked[0].params, family).toEqual([ACTIVE, true])
    }
  })

  it.each(
    PURE_TERMINATORS
  )('%s straight after the id is read as the id (it is trimmed)', async (_how, end) => {
    for (const path of [
      `/api/patients/${ARCHIVED}${end}`,
      `/api/payments/patient/${ARCHIVED}${end}`,
      `/api/patient-timeline/${ARCHIVED}${end}`,
      `/api/ortho-consent/${ARCHIVED}${end}`,
      `/api/access-management/patients/${ARCHIVED}${end}`,
    ]) {
      const { status } = await ask(path)
      expect(status, path).toBe(404)
    }
  })
})

describe('the lookup it makes', () => {
  it('is one query: the patient ids named, that are archived, the first row', async () => {
    await ask(`/api/patients/${ACTIVE}`)

    expect(h.asked).toHaveLength(1)
    const [query] = h.asked
    expect(query.sql).toMatch(/"patients"\."id" in \(\$1\)/)
    expect(query.sql).toMatch(/"patients"\."archived" = \$2/)
    expect(query.params).toEqual([ACTIVE, true])
    expect(query.limit).toBe(1)
  })

  it('serves the route for a patient that is not archived (or does not exist), and the route answers for itself', async () => {
    for (const path of [...pathDoors(ACTIVE), ...queryDoors(ACTIVE)]) {
      const { status, body } = await ask(path)
      expect(status, path).toBe(200)
      expect(body, path).toEqual({ reached: true })
    }
  })

  it('fails CLOSED: a lookup that cannot be made is a 500 and a logged error, never the route unguarded', async () => {
    h.failWith = new Error('connection refused')

    const { status, body } = await ask(`/api/patients/${ACTIVE}`)

    expect(status).toBe(500)
    expect(body).toEqual({ error: 'Failed' })
    expect(logError).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logError).mock.calls[0][0]).toBe(h.failWith)
    expect(JSON.stringify(body)).not.toContain('connection refused')
  })
})

describe('what the guard leaves alone', () => {
  it('an Administrator is never refused, and no lookup is made for one', async () => {
    asRole('admin')

    for (const path of [...pathDoors(ARCHIVED), ...queryDoors(ARCHIVED)]) {
      const { status, body } = await ask(path)
      expect(status, path).toBe(200)
      expect(body, path).toEqual({ reached: true })
    }
    expect(h.asked).toHaveLength(0)
  })

  it('nobody signed in: the route answers 401 for itself (no lookup)', async () => {
    getUser.mockResolvedValue(null)

    const { status, body } = await ask(`/api/patients/${ARCHIVED}`)

    expect(status).toBe(200)
    expect(body).toEqual({ reached: true })
    expect(h.asked).toHaveLength(0)
  })

  it.each([
    ['the kiosk (a device token, no user)', `/api/kiosk/patients/${ARCHIVED}`],
    ['the patient app’s portal', `/api/patient-portal/patients/${ARCHIVED}`],
    ['the patient app’s sign-in', `/api/patient-auth/patients/${ARCHIVED}`],
    ['the Team app’s own routes', `/api/staff-portal/patient/${ARCHIVED}`],
  ])('%s is not a staff door: it is not even asked who is calling', async (_what, path) => {
    const { status } = await ask(path)

    expect(status).toBe(200)
    expect(getUser).not.toHaveBeenCalled()
    expect(h.asked).toHaveLength(0)
  })

  // Review M-4. The exempt list is the four prefixes above and nothing else: it used to borrow the CSRF
  // layer's list of public routes too, so a prefix added THERE for an unrelated reason would have exempted
  // any patient door under it. These paths name no patient in a door of the table, so nobody is asked who is
  // calling and nothing is looked up, whether or not anyone is signed in (isGuardExempt itself is pinned in
  // patient-visibility.test.ts).
  it.each([
    ['a public X-ray share link', `/api/xrays/public/share/${ARCHIVED}`],
    ['a patient’s confirm link', `/api/appointment-workflow/public/confirm/${ARCHIVED}`],
    ['the website bookings intake', `/api/website-bookings?patientId=${ARCHIVED}`],
    ['Better Auth', '/api/auth/sign-in/email'],
    ['the cron', '/api/internal/cron/anything'],
  ])('%s names no patient in a door: no session read, no lookup', async (_what, path) => {
    for (const signedIn of [true, false]) {
      getUser.mockResolvedValue(signedIn ? { id: 'u-1', roleId: 'receptionist' } : null)
      const { status, body } = await ask(path)
      expect(status, `${path} signed in: ${signedIn}`).toBe(200)
      expect(body).toEqual({ reached: true })
    }
    expect(getUser).not.toHaveBeenCalled()
    expect(h.asked).toHaveLength(0)
  })

  it('a preflight is not a door', async () => {
    const { status } = await ask(`/api/patients/${ARCHIVED}`, 'OPTIONS')
    expect(status).toBe(200)
    expect(getUser).not.toHaveBeenCalled()
    expect(h.asked).toHaveLength(0)
  })

  it('a path that names no patient costs nothing: no session read, no lookup', async () => {
    for (const path of [
      '/api/patients',
      '/api/patients?archived=true',
      '/api/patients/search',
      '/api/patients/not-a-uuid',
      `/api/payments/${ARCHIVED}`, // a payment's own id
      `/api/invoices/${ARCHIVED}`, // an invoice's
      `/api/appointments/${ARCHIVED}`, // a visit's
      '/api/appointments/upcoming-alerts',
      '/api/appointments',
      `/api/patient-cases/${ARCHIVED}`, // a case's
      `/api/patient-cases/${ARCHIVED}/stages`,
      `/api/labs/cases/${ARCHIVED}/notify-patient`, // a lab case's
      `/api/ledger-adjustments/patient/${ARCHIVED}/plan`, // Administrator-only already
      `/api/appointments?doctorId=${ARCHIVED}`, // a key the door does not read
      '/api/appointments?patientId=not-a-uuid',
      '/api/appointments?patientId=',
      `/api/documents/instances?patientId=${ARCHIVED}`, // documents read `subjectId`, not this
      `/api/health?patientId=${ARCHIVED}`,
    ]) {
      const { status, body } = await ask(path)
      expect(status, path).toBe(200)
      expect(body, path).toEqual({ reached: true })
    }
    expect(getUser).not.toHaveBeenCalled()
    expect(h.asked).toHaveLength(0)
  })
})

describe('how the guard is wired', () => {
  const read = (rel: string) => withoutComments(readFileSync(join(BACKEND_SRC, rel), 'utf8'))

  it('the body it answers is the one routes/patients.ts gives a patient that does not exist', () => {
    expect(PATIENT_NOT_FOUND_MESSAGE).toBe('Patient not found')
    expect(read('routes/patients.ts')).toContain(
      `c.json({ error: '${PATIENT_NOT_FOUND_MESSAGE}' }, 404)`
    )
  })

  it('is registered ONCE in app.ts, for /api/*, after the session, request-id and CSRF layers and before any route is mounted', () => {
    const appSource = read('app.ts')

    const registrations = [
      ...appSource.matchAll(/app\.use\(\s*'\/api\/\*'\s*,\s*archivedPatientGuard\(/g),
    ]
    expect(registrations).toHaveLength(1)
    // It is given the session reader: the module never imports lib/rbac.
    expect(appSource).toContain('archivedPatientGuard(getCurrentUser)')

    const at = registrations[0].index as number
    const mustComeBefore = (what: string) => {
      const index = appSource.indexOf(what)
      expect(index, `${what} is registered in app.ts`).toBeGreaterThan(-1)
      expect(index, `${what} comes before the guard`).toBeLessThan(at)
    }
    // After the layers that resolve the session (the guard needs it; getCurrentUser is memoised)...
    mustComeBefore("app.use('/api/*', enforceInterfaceScope())")
    mustComeBefore("app.use('/api/*', enforcePasswordChange())")
    // ...and after the request id, the body limit, the private files, the audit log and CSRF (review M-1): a
    // refused call carries a request id, a request with no CSRF token is answered by the CSRF layer before
    // the guard can say "Patient not found" (so a forged one costs no lookup), and the archived patient's
    // answer looks like a missing patient's.
    mustComeBefore("c.set('requestId', id)")
    mustComeBefore('bodyLimitFor(c.req.path)')
    mustComeBefore("app.use('/api/*', privateFileLinks())")
    mustComeBefore("app.use('/api/*', auditMiddleware())")
    mustComeBefore("app.use('/api/*', csrfMiddleware())")
    // ...and before the first route is mounted: a global middleware only guards what is mounted after it.
    expect(appSource.indexOf('app.route(')).toBeGreaterThan(at)
    expect(appSource.indexOf("app.get('/api/health'")).toBeGreaterThan(at)
  })
})

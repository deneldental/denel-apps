/**
 * P2-47 (Task 8.17): a patient cannot be renamed to a name another patient already has.
 *
 * Adding a patient has always refused a name another patient holds — the WHOLE name, capitals
 * ignored, archived patients included (patient-create-name-race.test.ts). Editing never looked at
 * the name, so a rename could make the very pair an add refuses. `PATCH /api/patients/:id` now asks
 * the same question, through the same helper (`claimPatientName`, lib/patient-name.ts), inside the
 * transaction that writes the new name.
 *
 * HTTP-level tests through the real route against a real database, with committed fixtures (the
 * patients are named `IT …` and swept by `sweepLeakedFixtures`). The race tests force the interleave
 * the way the create test's direct attempt does, with a gate instead of a guessed pause: the real
 * helper runs (lock, lookup), and the request is then held, before it writes, until the other
 * request has reached the helper too and had a moment to run its own lookup. Without the lock both
 * get through; with it the second one is still waiting for the first one's commit and is refused.
 *
 *   DATABASE_URL=postgresql://framada:framada@localhost:5433/framada \
 *     npx vitest run tests/integration/patient-rename-name.test.ts
 */

import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'
import { isLocalDatabaseUrl } from '../_local-db'

const RAW_DB_URL = process.env.DATABASE_URL ?? ''
const IS_LOCAL = isLocalDatabaseUrl(RAW_DB_URL)
/** Never run against Neon/production — this suite commits rows. */
const skip = !IS_LOCAL

/**
 * The gate of the race tests. While `requests` is above 0, a request that has passed the name lookup is
 * held until that many requests have reached the helper, and a moment longer, before it writes.
 */
const gate = vi.hoisted(() => ({ requests: 0, entered: 0 }))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://localhost:5433/framada',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
    NODE_ENV: 'test',
  },
  validateBackendEnv: vi.fn(),
  isSelfHealEnabled: () => false,
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/audit', () => ({
  createAuditLog: vi.fn(),
  recordDiffAudit: vi.fn(),
  computeChangedFields: vi.fn(() => ({})),
  redactForAudit: vi.fn((row: unknown) => row),
  auditMiddleware: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async () => ({ success: true })),
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// The real helper, plus the gate after it: see the header.
vi.mock('../../src/lib/patient-name', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/patient-name')>()
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  return {
    ...actual,
    claimPatientName: async (...args: Parameters<typeof actual.claimPatientName>) => {
      gate.entered += 1
      await actual.claimPatientName(...args)
      if (gate.requests === 0) return
      // The other request may be waiting inside the helper, on the lock, and is counted already. With
      // no lock it has done its lookup within a few milliseconds of arriving: the moment lets it.
      const deadline = Date.now() + 5000
      while (gate.entered < gate.requests && Date.now() < deadline) await sleep(5)
      await sleep(100)
    },
  }
})

import { eq, inArray, sql } from 'drizzle-orm'
import { type DB, getDb } from '../../src/db'
import { patients, patientTagLinks, patientTags } from '../../src/db/schema'
import { createAuditLog, recordDiffAudit } from '../../src/lib/audit'
import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { patientsApp } from '../../src/routes/patients'
import { sweepLeakedFixtures } from './_fixtures'

const RUN = Date.now()
const TAG = `rename-${RUN}`
const TAG_NAME_PREFIX = 'IT Rename Tag '

let db: DB
let app: Hono<HonoEnv>
let adminUserId: string
let counter = 0
/** Every patient this file inserted directly, so a lowercase leftover cannot slip past the `IT %` sweep. */
const created: string[] = []
const createdTags: string[] = []

function makeApp(): Hono<HonoEnv> {
  const a = new Hono<HonoEnv>()
  a.route('/api/patients', patientsApp)
  return a
}

async function send(method: string, path: string, payload?: unknown) {
  const res = await app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    /* empty body */
  }
  return { status: res.status, body }
}

/** Insert a patient straight into the table (the route would refuse a second one of the same name). */
async function makePatient(name: string, extra: Partial<typeof patients.$inferInsert> = {}) {
  counter += 1
  const [row] = await db
    .insert(patients)
    .values({
      name,
      dob: new Date('1990-01-01'),
      gender: 'other',
      phone: '0240000020',
      patientId: `FD-REN-${RUN}-${counter}`,
      ...extra,
    })
    .returning()
  created.push(row.id)
  return row
}

async function rowOf(id: string) {
  const [row] = await db.select().from(patients).where(eq(patients.id, id))
  return row
}

/** An ordinary (non-system) tag, linked to `patientId`, so a tag sync would visibly remove it. */
async function linkOrdinaryTag(patientId: string): Promise<string> {
  const [tag] = await db
    .insert(patientTags)
    .values({ name: `${TAG_NAME_PREFIX}${TAG} ${counter}`, isSystem: false })
    .returning()
  createdTags.push(tag.id)
  await db.insert(patientTagLinks).values({ patientId, tagId: tag.id })
  return tag.id
}

async function tagIdsOf(patientId: string): Promise<string[]> {
  const links = await db
    .select({ tagId: patientTagLinks.tagId })
    .from(patientTagLinks)
    .where(eq(patientTagLinks.patientId, patientId))
  return links.map((l) => l.tagId)
}

async function holdersOf(name: string): Promise<number> {
  const rows = await db.execute<{ count: string }>(
    sql`SELECT COUNT(*)::text AS count FROM patients WHERE LOWER(name) = LOWER(${name})`
  )
  return Number(rows.rows[0].count)
}

/**
 * How many audit rows the route tried to write. A count, not `toHaveBeenCalled`: when that fails,
 * vitest prints every call, and the first argument of each is the whole database handle (a run that
 * should have failed in a second hangs for minutes formatting it).
 */
const auditRows = () =>
  vi.mocked(recordDiffAudit).mock.calls.length + vi.mocked(createAuditLog).mock.calls.length

const taken = (name: string) => ({ error: `A patient with the name "${name}" already exists.` })

describe.skipIf(skip)('PATCH /api/patients/:id refuses a name another patient already has', () => {
  beforeAll(async () => {
    db = getDb(RAW_DB_URL)
    await sweepLeakedFixtures()
    await db.execute(sql`DELETE FROM patient_tags WHERE name LIKE ${`${TAG_NAME_PREFIX}%`}`)

    const users = await db.execute<{ id: string }>(
      sql`SELECT id FROM "user" ORDER BY "createdAt" LIMIT 1`
    )
    adminUserId = users.rows[0]?.id
    if (!adminUserId) throw new Error('No rows in "user" — run `pnpm --filter backend seed:admin`')

    app = makeApp()
  })

  afterAll(async () => {
    if (skip || !db) return
    gate.requests = 0
    if (created.length) await db.delete(patients).where(inArray(patients.id, created))
    if (createdTags.length) await db.delete(patientTags).where(inArray(patientTags.id, createdTags))
    await sweepLeakedFixtures()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    gate.requests = 0
    gate.entered = 0
    vi.mocked(getCurrentUser).mockResolvedValue({
      id: adminUserId,
      email: 'admin@framada.app',
      name: 'Admin',
      role: 'admin',
      roleId: 'admin',
    } as never)
    vi.mocked(checkPermission).mockResolvedValue(true)
  })

  it("renaming a patient to another patient's name is refused with the sentence, in any capitals, and changes nothing", async () => {
    const takenName = `IT Rename Taken ${TAG}`
    await makePatient(takenName)
    const mover = await makePatient(`IT Rename Mover ${TAG}`)
    const tagId = await linkOrdinaryTag(mover.id)
    const swapped = [...takenName]
      .map((ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()))
      .join('')
    const before = await rowOf(mover.id)

    for (const typed of [takenName, takenName.toLowerCase(), takenName.toUpperCase(), swapped]) {
      // tagIds: [] would take the tag off if the tag sync ran.
      const { status, body } = await send('PATCH', `/api/patients/${mover.id}`, {
        name: typed,
        tagIds: [],
      })
      expect(status, typed).toBe(400)
      // The sentence quotes the name the other patient has, not the capitals that were typed.
      expect(body, typed).toEqual(taken(takenName))
    }

    expect(await rowOf(mover.id)).toEqual(before)
    expect(await tagIdsOf(mover.id)).toEqual([tagId])
    expect(auditRows()).toBe(0)
  })

  it('a rename to a name nobody has works', async () => {
    const patient = await makePatient(`IT Rename Before ${TAG}`)
    const free = `IT Rename Free ${TAG}`

    const { status, body } = await send('PATCH', `/api/patients/${patient.id}`, { name: free })

    expect(status).toBe(200)
    expect((body as { data: { name: string } }).data.name).toBe(free)
    expect((await rowOf(patient.id)).name).toBe(free)
    expect(auditRows()).toBe(1)
  })

  it('a change of capitals alone on its own name works', async () => {
    const patient = await makePatient(`IT Rename Caps ${TAG}`)
    const shouting = patient.name.toUpperCase()

    const changed = await send('PATCH', `/api/patients/${patient.id}`, { name: shouting })
    expect(changed.status).toBe(200)
    expect((await rowOf(patient.id)).name).toBe(shouting)

    // Its own name, sent back as it now stands, is no conflict either.
    const again = await send('PATCH', `/api/patients/${patient.id}`, { name: shouting })
    expect(again.status).toBe(200)
  })

  it('a patient who already shares a name with another can still be edited when the name is sent back unchanged', async () => {
    const twinName = `IT Rename Twin ${TAG}`
    const first = await makePatient(twinName)
    const second = await makePatient(twinName) // older rows can already share a name: nothing in the table forbids it

    // The edit form sends the stored name back on every save.
    const edited = await send('PATCH', `/api/patients/${first.id}`, {
      name: twinName,
      occupation: 'Edited',
    })
    expect(edited.status, JSON.stringify(edited.body)).toBe(200)
    expect((await rowOf(first.id)).occupation).toBe('Edited')

    // A change of capitals alone, on the other twin.
    const shouting = twinName.toUpperCase()
    const recased = await send('PATCH', `/api/patients/${second.id}`, {
      name: shouting,
      occupation: 'Edited too',
    })
    expect(recased.status, JSON.stringify(recased.body)).toBe(200)
    expect((await rowOf(second.id)).name).toBe(shouting)
  })

  it("renaming to an archived patient's name is refused", async () => {
    const archivedName = `IT Rename Archived ${TAG}`
    await makePatient(archivedName, { archived: true, archivedAt: new Date() })
    const mover = await makePatient(`IT Rename Mover Two ${TAG}`)

    const { status, body } = await send('PATCH', `/api/patients/${mover.id}`, {
      name: archivedName.toLowerCase(),
    })

    expect(status).toBe(400)
    expect(body).toEqual(taken(archivedName))
    expect((await rowOf(mover.id)).name).toBe(mover.name)
  })

  it('a body with no name edits as before', async () => {
    const sharedName = `IT Rename NoName ${TAG}`
    // An old `updatedAt`: the database stamps a new row with its own clock and the route stamps an edit
    // with Node's, which on Windows can lag by more than the few milliseconds this test takes.
    const patient = await makePatient(sharedName, {
      occupation: 'Before',
      updatedAt: new Date('2020-01-01T00:00:00Z'),
    })
    await makePatient(sharedName) // it shares its name with another; nothing in this body asks about the name
    const before = await rowOf(patient.id)

    const { status } = await send('PATCH', `/api/patients/${patient.id}`, { occupation: 'After' })

    expect(status).toBe(200)
    const after = await rowOf(patient.id)
    expect(after.occupation).toBe('After')
    expect(after.name).toBe(sharedName)
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime())
    expect(auditRows()).toBe(1)
  })

  it('two renames to the same free name at the same time: one 200, one 400', async () => {
    const a = await makePatient(`IT Rename Race A ${TAG}`)
    const b = await makePatient(`IT Rename Race B ${TAG}`)
    const nameA = `IT Rename Race Target ${TAG}`
    // Not the same capitals: the lock is keyed on the lower-cased name, so these still take turns.
    const nameB = nameA.toUpperCase()

    gate.requests = 2
    const [first, second] = await Promise.all([
      send('PATCH', `/api/patients/${a.id}`, { name: nameA }),
      send('PATCH', `/api/patients/${b.id}`, { name: nameB }),
    ])

    expect([first.status, second.status].sort()).toEqual([200, 400])
    const firstLost = first.status === 400
    const loser = firstLost ? first : second
    const winnerName = firstLost ? nameB : nameA
    expect(loser.body).toEqual(taken(winnerName))
    expect(await holdersOf(nameA)).toBe(1)
  })

  it('an add and a rename to the same free name at the same time: one wins, the other is refused', async () => {
    const mover = await makePatient(`IT Rename Mix Mover ${TAG}`)
    const target = `IT Rename Mix Target ${TAG}`

    gate.requests = 2
    const [added, renamed] = await Promise.all([
      send('POST', '/api/patients', {
        name: target.toUpperCase(),
        dob: '1990-01-01',
        gender: 'other',
        phone: '0240000022',
      }),
      send('PATCH', `/api/patients/${mover.id}`, { name: target }),
    ])

    expect([added.status, renamed.status].sort()).toEqual([200, 400])
    expect(await holdersOf(target)).toBe(1)
  })

  it('adding a patient with the name another patient was just renamed to is refused', async () => {
    const patient = await makePatient(`IT Rename Then Add ${TAG}`)
    const target = `IT Rename Then Add Target ${TAG}`
    const renamed = await send('PATCH', `/api/patients/${patient.id}`, { name: target })
    expect(renamed.status).toBe(200)

    const { status, body } = await send('POST', '/api/patients', {
      name: target.toUpperCase(),
      dob: '1990-01-01',
      gender: 'other',
      phone: '0240000021',
    })

    expect(status).toBe(400)
    expect(body).toEqual(taken(target))
    expect(await holdersOf(target)).toBe(1)
  })
})

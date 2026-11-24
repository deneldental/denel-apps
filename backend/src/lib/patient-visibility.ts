/**
 * patient-visibility.ts — an ARCHIVED patient is visible only to an Administrator (Task 8.20-B, the
 * owner's decision of 2026-11-23: "We agreed that will only be visible to Admin").
 *
 * Archiving is a flag on the patient row (`patients.archived`) and nothing else: no visit, plan, invoice,
 * reminder or lab case is touched, so Restore is instant and the clinic's history stays whole. Until this
 * module nothing ENFORCED the owner's rule: the list and the outreach audiences left archived patients
 * out, and every other read of a patient, or of a table that carries `patientId`, ignored the flag.
 *
 * The rule lives here, in five pieces:
 *
 *  - `canSeeArchivedPatients(user)`: true for the Administrator and nobody else (`roleId`, exactly as
 *    `isAdminUser` in lib/rbac.ts, the single definition of "is an admin"; a missing user is not one).
 *  - `visiblePatientsWhere(user)`: the condition for a query ON `patients` (undefined for an
 *    Administrator, `archived = false` for anyone else).
 *  - `patientVisibleSql(column, user)`: the condition for a query on a CHILD table keyed by a patient id
 *    (undefined for an Administrator, else a NOT EXISTS on the patient's archived flag, a primary-key
 *    lookup). A row with no patient (a NULL id) stays visible.
 *  - `activePatientsOnly()`: `archived = false` for the places that leave archived patients out for
 *    EVERYONE, the Administrator included (the Overview's counts and alerts: an alert is a to-do prompt,
 *    and the Administrator reaches an archived patient from Patient Records).
 *  - `archivedPatientGuard(getUser)`: the global middleware for the doors that name a patient in the PATH
 *    or the QUERY of a request. Hono hands a global middleware no route parameters, so the doors are a
 *    declarative table (`PATIENT_DOORS`, `BY_PATIENT_PREFIXES`, `QUERY_KEYED_LISTS`): adding a door is one
 *    line, and tests/unit/patient-doors-are-reviewed.test.ts reads every route file and fails when a route
 *    names a patient and the table does not.
 *
 * This module NEVER imports lib/rbac.ts. 105 backend test files automock that module, and an automocked
 * `isAdminUser` returns `undefined`, which reads as "not an administrator", silently: the rule would
 * hide data from the Administrator (or, written the other way round, show it to everyone) with every test
 * green. So the rule is written here from `ROLES`, the guard is HANDED the session reader (app.ts passes
 * `getCurrentUser`), and tests/unit/patient-visibility.test.ts pins that this rule and `isAdminUser` are the
 * same.
 *
 * What the guard does NOT reach, on purpose or as a known limit (the doors test lists every file):
 *  - a door whose patient id arrives in the BODY (a global middleware cannot read a body without consuming
 *    it): the lists and counts are Task 8.20-B2's, the doors that create a record for a patient a later,
 *    narrower fix; to use one a non-administrator needs the id of an archived patient from a stale tab;
 *  - money rows by their own id (a payment, an invoice, a statement): they keep the patient's name, because
 *    the till and the ledger must reconcile (the owner's ruling);
 *  - the kiosk (a device token, no user), the patient app and the Team app's own routes: not staff doors,
 *    skipped by prefix (`isGuardExempt`, a list of its own, not the CSRF layer's).
 */

import { and, eq, inArray, type SQL, type SQLWrapper, sql } from 'drizzle-orm'
import type { Context, MiddlewareHandler } from 'hono'
import { getDb } from '../db'
import { patients } from '../db/schema'
import { logError } from './logger'
import { ROLES } from './modules'
import type { HonoEnv } from './types'

/** Anyone who may be asked: a session user, or nobody. Only `roleId` is read. */
type Viewer = { roleId?: string | null } | null | undefined

/**
 * Who may see an archived patient: the Administrator, by `roleId`. Pure, no query. The same rule as
 * `isAdminUser` (lib/rbac.ts): `roleId` is the field the permission engine reads, and Better Auth's own
 * `role` column makes nobody an Administrator here.
 */
export function canSeeArchivedPatients(user: Viewer): boolean {
  return user?.roleId === ROLES.ADMIN
}

/** For a query ON `patients`: undefined for an Administrator, `archived = false` for everyone else. */
export function visiblePatientsWhere(user: Viewer): SQL | undefined {
  return canSeeArchivedPatients(user) ? undefined : eq(patients.archived, false)
}

/** The patients row inside `patientVisibleSql` has its own name, so it can sit beside an outer `patients`. */
const ARCHIVED_PATIENT = sql.raw('archived_patient')

/**
 * For a query on a CHILD table: undefined for an Administrator, else "the row's patient is not archived".
 * `patientIdColumn` is the child table's column (`appointments.patientId`); a row whose id is NULL matches
 * no patient and stays visible. The inner table is aliased because the column keeps the OUTER table's name:
 * without the alias, `"patients"."id" = "patients"."id"` would compare the inner row with itself in a query
 * that already reads `patients`.
 */
export function patientVisibleSql(patientIdColumn: SQLWrapper, user: Viewer): SQL | undefined {
  if (canSeeArchivedPatients(user)) return undefined
  return sql`not exists (select 1 from ${patients} ${ARCHIVED_PATIENT} where ${ARCHIVED_PATIENT}.id = ${patientIdColumn} and ${ARCHIVED_PATIENT}.archived)`
}

/**
 * `archived = false` for the places that leave archived patients out for EVERYONE, the Administrator
 * included (the Overview's counts and alerts). Takes no user on purpose: a named export so one place says it.
 * Needs `patients` in the query's FROM or JOIN (as `contactablePatientsWhere` does); for a CHILD table that
 * is not joined to `patients`, `patientVisibleSql(column, null)` is the same rule (nobody is an Administrator).
 */
export function activePatientsOnly(): SQL {
  return eq(patients.archived, false)
}

/** What a row has to say about itself for `redactArchivedPatient` to judge it: only `archived` is read. */
type PatientRowLike = {
  archived?: boolean | null
  id?: unknown
  name?: unknown
  patientId?: unknown
}

/** The keys of a patient an ARCHIVED one still shows on a money row: who it was (the name) and the code. */
const SHOWN_OF_AN_ARCHIVED_PATIENT = ['id', 'name', 'patientId'] as const

/**
 * A patient nested in a MONEY row (a payment, an invoice, a plan, an outstanding bill), for a viewer who may
 * not see archived patients: an ARCHIVED one is cut down to its `id`, `name` and printed code (`patientId`),
 * and every other key goes, the `archived` flags and the contact and guardian details with it (Task
 * 8.20-B2b, review M-2 of B1). The ruling that keeps money rows keeps the NAME, because the till and the
 * ledger must reconcile; it never kept a phone number, a date of birth or the word "archived", which a whole
 * patient row sent along used to tell a receptionist.
 *
 * An Administrator, an active patient, a row that carries no `archived` flag (a read that did not select it)
 * and a missing row (null, undefined) come back as they are, the same object. A read that nests only a few
 * columns must ask for `archived` too, or an archived patient on it cannot be told from an active one. Pure,
 * and it never changes the row it is given.
 */
export function redactArchivedPatient<T extends PatientRowLike | null | undefined>(
  row: T,
  user: Viewer
): T {
  if (!row || canSeeArchivedPatients(user) || row.archived !== true) return row
  const shown: Record<string, unknown> = {}
  for (const key of SHOWN_OF_AN_ARCHIVED_PATIENT) if (key in row) shown[key] = row[key]
  return shown as T
}

// ── The guard ─────────────────────────────────────────────────────────────────

/** What a missing patient is answered, and the body `routes/patients.ts` gives one: nothing says "archived". */
export const PATIENT_NOT_FOUND_MESSAGE = 'Patient not found'

/**
 * A patient id written one way. Postgres reads a `uuid` in capitals, in braces, without hyphens or with a
 * hyphen after any group of four digits, so `/api/patients/A0EEBC999C0B4EF8BB6D6BB9BD380A11` is the same
 * patient as the hyphenated form, and a guard that only recognised the canonical spelling would be walked
 * round by the other one. This takes more than Postgres does (a hyphen anywhere, spaces round it): a
 * candidate Postgres would refuse is only an extra lookup, never a gap. Null for text that is no id.
 */
export function normalizePatientId(raw: string): string | null {
  let text = raw.trim()
  if (text.startsWith('{') && text.endsWith('}')) text = text.slice(1, -1)
  text = text.replaceAll('-', '')
  if (!/^[0-9a-fA-F]{32}$/.test(text)) return null
  const hex = text.toLowerCase()
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * The modules whose routes are keyed `/api/<prefix>/patient/:patientId` (and, under it, anything: a patient's
 * credit, its archived invoices, its prescription stages). Adding one is one line. Verified against the real
 * route files by tests/unit/patient-doors-are-reviewed.test.ts, which also fails for a prefix no route uses.
 */
export const BY_PATIENT_PREFIXES: readonly string[] = [
  'payments',
  'invoices',
  'estimates',
  'payment-plans',
  'treatment-plans',
  'recare',
  'patient-reminders',
  'odontogram',
  'perio-chart',
  'xrays',
  'xrays/share-links',
  'medical-records',
  'wallet',
  'patient-cases',
  'patient-statements',
  'patient-tags',
  'insurance/reconciliation',
  'patient-media/photos',
  'patient-media/documents',
  'consent-forms/signed',
]

/**
 * What may follow a patient's id in a door's path: nothing, or a `/` and ANYTHING. Not `.*`: `.` does not
 * match a line terminator, so a path ending in `%0A`, `%0D`, U+2028 or U+2029 (decoded, a real one),
 * `DELETE /api/patient-tags/patient/<id>/<tag>%0A` for instance, which Hono still routes because the tag is a
 * parameter, matched no door and the guard read no patient (review I-1). `[\s\S]` matches every character.
 * It is written once, here, so every family shares it. The id itself is `[^/]+`, which does match them
 * (`normalizePatientId` trims them off), and the other patterns in this module have no `.` (a query list is an
 * exact path, `isGuardExempt` compares prefixes, and `$` without the `m` flag is the end of the text only).
 */
const BELOW_AN_ID = String.raw`(?:/[\s\S]*)?$`

/** A door: `head`, `/`, the patient id (group 1), then anything below it. */
const doorUnder = (head: string): RegExp => new RegExp(`^${head}/([^/]+)${BELOW_AN_ID}`)

/**
 * The doors that name a patient in the PATH. Group 1 of `re` is the id. Each takes anything below the id
 * (`BELOW_AN_ID`), so a route added under a patient is guarded without a new line. A segment that is not an
 * id (`/api/patients/search`) names no patient and is left alone (`normalizePatientId` is null for it).
 */
export const PATIENT_DOORS: ReadonlyArray<{ name: string; re: RegExp }> = [
  {
    name: 'the patient record and everything under it (/api/patients/:id/…)',
    re: doorUnder('/api/patients'),
  },
  {
    name: 'a patient’s own rows (/api/<module>/patient/:id/…)',
    re: doorUnder(`/api/(?:${BY_PATIENT_PREFIXES.join('|')})/patient`),
  },
  {
    name: 'the patient timeline (/api/patient-timeline/:id)',
    re: doorUnder('/api/patient-timeline'),
  },
  {
    name: 'ortho consent (/api/ortho-consent/:id/…)',
    re: doorUnder('/api/ortho-consent'),
  },
  {
    name: 'the patient app’s access (/api/access-management/patients/:id/…)',
    re: doorUnder('/api/access-management/patients'),
  },
]

/**
 * The list doors that take a patient id in the QUERY (`GET /api/appointments?patientId=`): the path, and the
 * query keys that carry it. `documents/instances` calls it `subjectId` (a patient's id is a subject id; a
 * staff member's is never a patient's, so the lookup finds nothing for it).
 */
export const QUERY_KEYED_LISTS: ReadonlyArray<{ path: string; keys: readonly string[] }> = [
  { path: '/api/appointments', keys: ['patientId'] },
  { path: '/api/labs/cases', keys: ['patientId'] },
  { path: '/api/recare', keys: ['patientId'] },
  { path: '/api/credit-notes', keys: ['patientId'] },
  { path: '/api/insurance/reconciliation', keys: ['patientId'] },
  { path: '/api/consent-forms/pending', keys: ['patientId'] },
  { path: '/api/documents/instances', keys: ['subjectId'] },
  { path: '/api/tax-calculations', keys: ['patientId'] },
]

/**
 * The patients a request names, written one way (`normalizePatientId`): the id of every door of
 * `PATIENT_DOORS` its path matches, and every value of the query key of a `QUERY_KEYED_LISTS` path (every
 * value, not only the first one a route reads). Empty for a request that names no patient. `queryValues`
 * is asked only for a path that has a patient key in it, so a request that names no patient parses nothing.
 */
export function patientIdsInRequest(
  path: string,
  queryValues: (key: string) => readonly string[] | undefined
): string[] {
  const ids = new Set<string>()
  for (const door of PATIENT_DOORS) {
    const raw = door.re.exec(path)?.[1]
    const id = raw === undefined ? null : normalizePatientId(raw)
    if (id) ids.add(id)
  }
  // A trailing slash is read as the list it would be if strict routing were off (see archivedPatientGuard).
  const list = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
  for (const door of QUERY_KEYED_LISTS) {
    if (list !== door.path) continue
    for (const key of door.keys) {
      for (const raw of queryValues(key) ?? []) {
        const id = normalizePatientId(raw)
        if (id) ids.add(id)
      }
    }
  }
  return [...ids]
}

/** Not staff doors: the kiosk (a device token, no user), the patient app, the Team app's own routes. */
const NOT_STAFF_PREFIXES = [
  '/api/kiosk',
  '/api/patient-portal',
  '/api/patient-auth',
  '/api/staff-portal',
]

/**
 * Paths the guard never looks at: the kiosk (a device token, no user), the patient app (patient sessions
 * are not staff sessions) and the Team app's own routes (the signed-in person's own data). A list of this
 * module's own, deliberately NOT the CSRF layer's list of public routes (review M-4): a prefix added there for
 * an unrelated reason would have silently exempted any patient door under it. The public routes are not
 * exempt by name; they name no patient in a door of the table, so the guard passes them on without a session
 * read or a lookup. No door sits under one of the four prefixes either, so today this is belt and braces: it
 * keeps a shape added later from guarding what is not a staff door.
 */
export function isGuardExempt(path: string): boolean {
  return NOT_STAFF_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

/** Reads the signed-in person for a request: app.ts hands in `getCurrentUser` (memoised per request). */
export type SessionReader = (c: Context<HonoEnv>) => Promise<Viewer>

/** One query: is any of these patients archived? */
async function anyArchivedPatient(ids: string[]): Promise<boolean> {
  const db = getDb(process.env.DATABASE_URL as string)
  const rows = await db
    .select({ id: patients.id })
    .from(patients)
    .where(and(inArray(patients.id, ids), eq(patients.archived, true)))
    .limit(1)
  return rows.length > 0
}

/**
 * The global guard: a request that names an ARCHIVED patient in its path or query is answered
 * `404 { error: 'Patient not found' }` unless the caller is an Administrator.
 *
 *  - It does nothing for a path that names no patient (no session read, no query), for the paths of
 *    `isGuardExempt`, for a preflight, for nobody signed in (the route answers 401 itself), or for an
 *    Administrator (no query).
 *  - For anyone else it makes ONE lookup (`patients where id in (…) and archived = true limit 1`) on the ids
 *    the request names. An archived patient is the same 404 the patients route gives a patient that does
 *    not exist; an active patient, or no such patient, goes on to the route, which answers for itself.
 *  - It FAILS CLOSED: a lookup that cannot be made is a logged 500, never the route served unguarded.
 *
 * Register it ONCE in app.ts, for `/api/*`, after the session is readable (`enforceInterfaceScope` resolves
 * it; `getCurrentUser` is memoised, so reading it here costs nothing), after the request-id, body-limit,
 * private-file, audit and CSRF layers, and before any route is mounted (review M-1): a refused call then
 * carries a request id, a request with no CSRF token is answered by the CSRF layer first (a forged one costs
 * no lookup), and an archived patient's answer is the same as a missing patient's.
 * `getUser` is `getCurrentUser`; it is handed in because this module never imports lib/rbac.
 *
 * A path with a trailing slash is read as the door it would be if strict routing were off. Hono is strict by
 * default and answers its own plain-text 404 for it, so the guard's JSON 404 for an archived patient's id is
 * a visible difference, and an ACCEPTED one: the guard stays a superset of the router on purpose, because if
 * strict routing is ever turned off a guard that skipped trailing slashes would become a bypass.
 */
export function archivedPatientGuard(getUser: SessionReader): MiddlewareHandler<HonoEnv> {
  return async (c, next) => {
    if (c.req.method === 'OPTIONS') return next()
    const path = c.req.path
    if (isGuardExempt(path)) return next()

    const ids = patientIdsInRequest(path, (key) => c.req.queries(key))
    if (ids.length === 0) return next()

    const user = await getUser(c)
    if (!user || canSeeArchivedPatients(user)) return next()

    let archived: boolean
    try {
      archived = await anyArchivedPatient(ids)
    } catch (error) {
      logError(error, {
        context: '[archived-patient-guard] the lookup failed; the request was refused',
        method: c.req.method,
        path,
      })
      return c.json({ error: 'Failed' }, 500)
    }
    if (archived) return c.json({ error: PATIENT_NOT_FOUND_MESSAGE }, 404)
    return next()
  }
}

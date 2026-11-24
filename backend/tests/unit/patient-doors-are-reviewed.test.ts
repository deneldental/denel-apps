/**
 * Every route file that takes a patient id from the caller has been reviewed against the owner's rule
 * "an archived patient is visible only to an Administrator" (Task 8.20-B1).
 *
 * The rule is enforced in two ways: a global guard answers 404 for a request that names an archived patient
 * in its path or query (`archivedPatientGuard`, `lib/patient-visibility.ts`), and the lists, counts and
 * alerts leave archived patients out in SQL (Tasks 8.20-B2a and 8.20-B2b). Both need to know where a patient
 * id comes in, and nothing listed those places, so a new `/patient/:patientId` route, or a new `?patientId=`
 * filter, would have shipped open to everyone until someone happened to read it. This test is that list.
 *
 * It reads the backend source (code, not comments) for every file in `routes/` that has a door, by three
 * hooks:
 *   path   a route whose path names a patient: a parameter called `:patientId`, `:pid` or anything with
 *          "patient" in its name, or a parameter right after a `/patient/`, `/patients/`, `/by-patient/`,
 *          `/for-patient/` or `/of-patient/` segment;
 *   query  a read of `patientId` / `subjectId` from the query string: `c.req.query('patientId')`, a
 *          destructuring of `c.req.query()`, a property of the object `const q = c.req.query()` returned, or
 *          `searchParams.get('patientId')`;
 *   body   a `patientId` / `subjectId` read from a request body: `body.patientId`, `data.patientId`, a zod
 *          key, a destructuring of the body, a multipart field.
 * Each such file must be named in DOORS below with one or more classes and a reason:
 *
 *   guarded          its path and query doors are matched by the guard's table (`PATIENT_DOORS`,
 *                    `BY_PATIENT_PREFIXES`, `QUERY_KEYED_LISTS`). Checked against the real routes below:
 *                    the full URL of every one is built from `app.ts`'s mount and the guard must read the
 *                    patient out of it.
 *   admin-only       every route of the file asks for an Administrator first (`gate` is counted against the
 *                    route registrations), so the guard is not needed.
 *   body-keyed       a door whose patient id arrives in the BODY. A known limit: a global middleware cannot
 *                    read a body without consuming it, and to use one of these a non-administrator needs the
 *                    id of an archived patient from a stale tab. (The doors that CREATE a record for a
 *                    patient are a later, narrower fix.)
 *   history          the file also serves money or ledger rows by their own id (the payments table, a
 *                    receipt, a statement, the outstanding list) which keep the patient's name, by the
 *                    owner's ruling: the till and the ledger must reconcile. Not guarded.
 *   list-filtered    the file also serves lists, counts or by-id reads of patients' rows (or reads a patient by
 *                    the id in the body) and leaves an archived patient out of them in its own queries
 *                    (Tasks 8.20-B2a and 8.20-B2b): it asks `patientVisibleSql`, `visiblePatientsWhere` or
 *                    `activePatientsOnly`, or hands the rule to a service with `canSeeArchivedPatients`.
 *                    Asserted by (g) below; the rows each query leaves out are proved in
 *                    tests/routes/archived-patient-lists.test.ts, archived-patient-clinical-lists.test.ts,
 *                    archived-patient-other-lists.test.ts, kiosk-archived-patients.test.ts and
 *                    tests/integration/archived-patient-overview.test.ts, archived-patient-lists.test.ts.
 *   redacted         the file serves MONEY rows that nest a patient (a payment, an invoice, a plan, the
 *                    outstanding list): they keep the patient's NAME (the till and the ledger must reconcile),
 *                    but an ARCHIVED patient on them is cut down to its name and code for anyone but an
 *                    Administrator (`redactArchivedPatient`, Task 8.20-B2b, review M-2). Asserted by (h).
 *
 * The test fails when
 *   (a) a route file has a door and is not listed: classify it;
 *   (a2) a route is registered with a path that is not a string literal, or on a receiver the scan cannot read (a
 *       router that is neither named `...App` nor declared with `new Hono` in its own file: a factory-built router,
 *       a chain on the constructor, a cast, a class field): a door could hide there (Fix round 1 and 2, review M-4);
 *   (b) a class is unknown or a reason is missing (`list-pending-B2` is gone: Task 8.20-B2b finished every
 *       file that waited, and a file classed that way fails here);
 *   (c) a listed file has no door any more (or is gone): a stale entry;
 *   (d) a class does not match the hooks: a path or query door needs `guarded` (or `admin-only`), a body door
 *       needs `body-keyed` (or `admin-only`), and `guarded` / `body-keyed` need such a door to stand on;
 *   (e) the guard cannot read the patient out of a real path or query door of a `guarded` file, also when a
 *       line terminator follows the id or ends the path;
 *   (f) the guard's table names a door no route has (a stale shape), or an `admin-only` file has a route
 *       whose own first statement does not ask for an Administrator;
 *   (g) a `list-filtered` file (or one of the door-less files in FILTERED_WITHOUT_A_DOOR) no longer calls a
 *       visibility helper in its code;
 *   (h) a `redacted` file (or one of the door-less files in REDACTED_WITHOUT_A_DOOR) no longer calls
 *       `redactArchivedPatient`;
 *   (i) a file under routes/ or lib/ reads the `patients` table or a patient relation and is not classified in
 *       READS_PATIENTS (the widest net: DOORS lists only the files that take a patient id from the caller), or
 *       an entry no longer reads patients, or its class is not true of its code (Fix round 1, review M-3);
 *   (j) the option that tells a list service to leave archived patients out is optional again:
 *       `hideArchivedPatients` must be a REQUIRED property wherever it is declared (Fix round 1, review M-2);
 * and, beside it, that no backend file but the four named in ARCHIVED_COLUMN_READERS reads
 * `patients.archived`: who sees an archived patient is decided in one place.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  BY_PATIENT_PREFIXES,
  PATIENT_DOORS,
  patientIdsInRequest,
  QUERY_KEYED_LISTS,
} from '../../src/lib/patient-visibility'
import { BACKEND_SRC, codeLines, sourceFiles, withoutComments } from './_source-scan'

type DoorClass = 'guarded' | 'admin-only' | 'body-keyed' | 'history' | 'list-filtered' | 'redacted'
const CLASSES: DoorClass[] = [
  'guarded',
  'admin-only',
  'body-keyed',
  'history',
  'list-filtered',
  'redacted',
]

interface FileDoors {
  classes: DoorClass[]
  /** One line: which doors the file has and why each class applies. */
  why: string
  /** `admin-only`: matches once per route that asks for an Administrator. */
  gate?: RegExp
}

/**
 * Every route file with a door, by name under `backend/src/routes` (judged by reading each door,
 * 2026-11-23). A new one is added here by whoever adds the door, after asking: is this reachable by a
 * non-administrator, and does an archived patient's data come out of it?
 */
const DOORS: Record<string, FileDoors> = {
  'access-management.ts': {
    classes: ['guarded', 'list-filtered'],
    why: 'GET /patients/:id/sessions and POST /patients/:id/revoke-pwa, /revoke-sessions work on the patient app’s sessions: guarded, though no built-in role but the Administrator holds access_management; GET /patients lists every patient with app access (name, phone, e-mail) and leaves an archived one, and its total, to the Administrator (B2b, review M-3a)',
  },
  'appointments.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /?patientId= is guarded; POST / and PATCH /:id take patientId in the body; the calendar and the list view hide an archived patient from a non-administrator, the bell from everyone, and GET, PATCH and DELETE /:id find a hidden visit as the route’s own 404 (B2a)',
  },
  'consent-forms.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /signed/patient/:patientId and GET /pending?patientId= are guarded; POST /signed takes patientId in the body; GET /signed, GET /signed/:id and the "Consent due" list (GET /pending, through the service’s hideArchivedPatients) leave an archived patient to the Administrator (B2b)',
  },
  'credit-notes.ts': {
    classes: ['guarded', 'history'],
    why: 'GET /?patientId= is guarded; a credit note is a money row (invoice, amount, reason) that carries the patient’s id and no name, kept for the ledger: the list names nobody, so nothing in it is filtered (read in B2b)',
  },
  'documents.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /instances?subjectId= is guarded (a patient’s id is a subject id); POST /instances and /instances/upload take subjectId in the body; the unfiltered GET /instances and GET /instances/:id leave an archived patient’s documents to the Administrator (B2b)',
  },
  'estimates.ts': {
    classes: ['guarded'],
    why: 'GET /patient/:patientId is guarded; /:id is an estimate’s own id',
  },
  'insurance-claims.ts': {
    classes: ['body-keyed', 'list-filtered'],
    why: 'POST /claims takes patientId in the body; GET /claims lists claims with patient names and leaves an archived patient’s to the Administrator (B2b)',
  },
  'insurance.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /reconciliation/patient/:patientId and GET /reconciliation?patientId= are guarded; POST /reconciliation takes patientId in the body (Insurance is off by default and the money doors are Administrator-only while it is); the unfiltered GET /reconciliation leaves an archived patient’s entries to the Administrator (B2b)',
  },
  'invoices.ts': {
    classes: ['guarded', 'body-keyed', 'history', 'redacted'],
    why: 'GET /patient/:patientId (and /archived) is guarded; POST / and POST /estimate take patientId in the body; the invoice list, an invoice by its id and the outstanding list are money history kept with the patient’s name, and an archived patient on them is cut down to its name and code for a non-administrator (B2b, review M-2)',
  },
  'kiosk.ts': {
    classes: ['body-keyed', 'list-filtered'],
    why: 'the kiosk signs in with a device token and has no user, so the guard skips /api/kiosk: its two patient lookups (GET /xrays/patients, /consents/patients) leave archived patients out for everyone (the kiosk operator is never an Administrator) and POST /xrays and /consents/sign, which take patientId in the body, refuse an archived or missing patient before they write (B2b)',
  },
  'labs.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /cases?patientId= is guarded; POST /cases takes patientId in the body; the case list (the Team app’s lab technician included) and every door that names a case or a photo by its id (GET, PATCH and DELETE /cases/:id, sms-preview, notify-patient, status-history, POST /cases/:id/photos, DELETE /photos/:id) leave an archived patient’s cases to the Administrator, a hidden case being the route’s own 404 (B2b, 8.21-E); GET /cases/expense-ready, the daily report’s lab bills to pay, keeps every case (the lab must be paid) and answers patient: null for an archived patient to a non-administrator (B2b); POST /cases/:id/clear-expense pays such a bill for everyone and answers the expense and the case id only (8.21-E)',
  },
  'ledger-adjustments.ts': {
    classes: ['admin-only'],
    gate: /await requireAdmin\(c\)/g,
    why: 'every route asks requireAdmin first, so a non-administrator reaches none of its patient doors',
  },
  'medical-records.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /patient/:patientId is guarded; POST / takes patientId in the body; GET / (the legacy list, and its total) and GET /pending (notes to write) hide an archived patient from a non-administrator (B2a), and so do GET, PATCH and DELETE /:id, which find a hidden record as the route’s own 404 (B2b)',
  },
  'odontogram.ts': {
    classes: ['guarded', 'body-keyed'],
    why: 'GET /patient/:patientId is guarded; POST / takes patientId in the body',
  },
  'ortho-consent.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'PATCH /:patientId/delete is guarded; POST / takes patientId in the body; GET / lists the orthodontic patients with name and phone and leaves an archived patient to the Administrator (B2b)',
  },
  'patient-auth.ts': {
    classes: ['body-keyed'],
    why: 'the patient app’s own sign-in (POST /select-profile, /sign-app-consent): the id must be one of the profiles on the caller’s trusted phone. Patient sessions are not staff and the app is unchanged (ruling 5)',
  },
  'patient-cases.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /patient/:patientId and its four sub-lists are guarded; POST / takes patientId in the body; GET / and GET /prescription-stages/all list every patient’s cases and prescriptions, and GET, PATCH, DELETE /:id and POST /:id/stages find a case by its own id: all leave an archived patient to the Administrator, a hidden case being the route’s own 404 (B2b). The stage routes keyed by a STAGE id (PATCH and DELETE /:id/stages/:stageId) read no case and stay a known limit',
  },
  'patient-media.ts': {
    classes: ['guarded', 'body-keyed'],
    why: 'GET /photos/patient/:patientId and /documents/patient/:patientId are guarded; POST /photos and /documents take patientId in the body',
  },
  'patient-reminders.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /patient/:patientId is guarded; POST / takes patientId in the body; GET / (the Overview’s feed of patient reminders, and its total) hides an archived patient from a non-administrator (B2a)',
  },
  'patient-statements.ts': {
    classes: ['guarded', 'history'],
    why: 'GET and POST /patient/:patientId are guarded; a statement is built from money rows that keep the patient’s name',
  },
  'patient-tags.ts': {
    classes: ['guarded'],
    why: 'GET and POST /patient/:patientId and DELETE /patient/:patientId/:tagId are guarded',
  },
  'patient-timeline.ts': {
    classes: ['guarded'],
    why: 'GET and POST /:patientId are guarded',
  },
  'patients.ts': {
    classes: ['guarded'],
    why: 'every route under /:id (the record, summary, ledger, archive, restore, delete and the patient app’s access) is guarded; the list itself refuses the Archived view to a non-administrator and leaves archived patients out of the Active view, tag chips included (in the route)',
  },
  'payment-plans.ts': {
    classes: ['guarded', 'body-keyed', 'history', 'list-filtered', 'redacted'],
    why: 'GET /patient/:patientId (and /archived) is guarded; POST / and POST /v2 take patientId in the body; plans by their own id, the Payments page’s lists (?status=, /outstanding) and the plan list are money history, and an archived patient on them is cut down to its name and code for a non-administrator (B2b, review M-2); GET /overdue without a status (the Overview and Reminders cards, which text the patient) hides an archived patient from a non-administrator (B2a)',
  },
  'payments.ts': {
    classes: ['guarded', 'body-keyed', 'history', 'list-filtered', 'redacted'],
    why: 'GET /patient/:patientId (and /credit) is guarded; POST /, /draft and /refund take patientId in the body; the payments table and a receipt are money history kept with the patient’s name, an archived patient on the table being cut down to its name and code for a non-administrator (B2b, review M-2); GET /patients-with-credit, where a refund is chosen, leaves an archived patient to the Administrator (B2b, through the service’s hideArchivedPatients)',
  },
  'perio-chart.ts': {
    classes: ['guarded', 'body-keyed'],
    why: 'GET /patient/:patientId is guarded; POST / takes patientId in the body',
  },
  'recare.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /patient/:patientId and GET /?patientId= are guarded; POST / and /auto-from-record take patientId in the body; the unfiltered GET / leaves an archived patient’s plans to the Administrator (B2b)',
  },
  'reminders.ts': {
    classes: ['body-keyed', 'list-filtered'],
    why: 'POST /payment (the payment reminder, which TEXTS the patient) takes patientId in the body, so the guard cannot see it: the route reads the patient through visiblePatientsWhere, and an archived one is the route’s own "Patient not found" for a non-administrator (B2a)',
  },
  'scheduled-reminders.ts': {
    classes: ['body-keyed', 'list-filtered'],
    why: 'POST / and PATCH /:id take patientId in the body; GET / lists reminders with patient names and leaves an archived patient’s to the Administrator (B2b; a reminder with no patient stays)',
  },
  'tax-calculations.ts': {
    classes: ['guarded', 'body-keyed'],
    why: 'GET /?patientId= is guarded; POST /save takes patientId in the body',
  },
  'treatment-plans.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /patient/:patientId is guarded; POST / takes patientId in the body; GET / lists every patient’s plans and estimates, and GET, PATCH and DELETE /:id find a plan by its own id: all leave an archived patient to the Administrator, a hidden plan being the route’s own 404 (B2b); PATCH /items/:itemId finds the item through its plan with the same condition, in the read and in the UPDATE WHERE, so an archived patient plan item is the same 404 (Task 8.21-B fix round 2)',
  },
  'walk-in.ts': {
    classes: ['body-keyed'],
    why: 'POST / (a walk-in visit and its estimate) takes patientId in the body',
  },
  'wallet.ts': {
    classes: ['guarded'],
    why: 'GET /patient/:patientId and POST /patient/:patientId/credit, /allocate are guarded (the credit door is also Administrator-only by rule)',
  },
  'website-bookings.ts': {
    classes: ['body-keyed', 'list-filtered'],
    why: 'POST /:id/convert-to-appointment may take patientId in the body (an existing patient to book the web request for: a known limit, the route reads no patient to hang a condition on); GET / and the convert door find a booking linked to an archived patient (a patient-app request) through the condition, so it is the Administrator’s (B2b)',
  },
  'xrays.ts': {
    classes: ['guarded', 'body-keyed', 'list-filtered'],
    why: 'GET /patient/:patientId and GET /share-links/patient/:patientId are guarded; POST / takes patientId in the body; GET / lists every patient’s X-rays and its total, GET, PATCH and DELETE /:id and the share door POST /share (which hands X-rays to someone outside the clinic) find an X-ray through the condition: all leave an archived patient to the Administrator (B2b)',
  },
}

/**
 * Route files with NO patient-keyed door (nothing in a path, a query or a body names a patient) that still
 * list or count patients' rows and leave an archived patient out (Task 8.20-B2a). They are not in DOORS (which
 * is the list of files that take a patient id from the caller), and (g) holds them to the same assertion.
 */
const FILTERED_WITHOUT_A_DOOR: Record<string, string> = {
  'dashboard.ts':
    'every count, card and alert of the Overview (new patients, total patients, the visit counts, notes to write, upcoming visits, the doctor’s latest stages, birthdays and follow-ups) leaves an archived patient out for EVERYONE, the administrator included',
  'worklist.ts':
    'loadVisits, behind both lenses (/doctor and /reception), hides an archived patient’s visits and standalone estimates from a non-administrator',
}

/**
 * Route files with NO patient-keyed door that serve MONEY rows nesting a patient and cut an archived one down
 * to its name and code for a non-administrator (Task 8.20-B2b, review M-2). Held to check (h) as the
 * `redacted` files of DOORS are.
 */
const REDACTED_WITHOUT_A_DOOR: Record<string, string> = {
  'clinic-ledger.ts':
    'GET /outstanding, the outstanding invoices with their patient (name, code, phone), is money history kept with the patient’s name; an archived patient on it is cut down to its name and code for a non-administrator',
}

/**
 * What a file must call to count as asking the rule: one of the helpers of lib/patient-visibility.ts. A route
 * that hands the rule to a service (a list the service builds: the refund list, the X-ray and lab searches, the
 * "Consent due" list) asks `canSeeArchivedPatients` for the flag it passes.
 */
const VISIBILITY_HELPER_CALL =
  /(?<![A-Za-z0-9_$.])(?:patientVisibleSql|visiblePatientsWhere|activePatientsOnly|canSeeArchivedPatients)\s*\(/

/** What a `redacted` file must call: the one function that cuts an archived patient down on a money row. */
const REDACTION_CALL = /(?<![A-Za-z0-9_$.])redactArchivedPatient\s*\(/

/** The only files that read `patients.archived`, and why each does. */
const ARCHIVED_COLUMN_READERS: Record<string, string> = {
  'lib/patient-visibility.ts':
    'where the rule is written: who sees archived patients (visiblePatientsWhere, patientVisibleSql, activePatientsOnly) and the guard’s lookup',
  'lib/comms-consent.ts':
    'the outreach condition (contactablePatientsWhere): not opted out AND not archived (Task 8.12)',
  'lib/scheduler.ts':
    'handlePatientReminder selects the flag of the ONE patient a due reminder belongs to, to close a system-made reminder for a patient archived since (Task 8.9): a select-list entry, not a condition',
  'routes/patients.ts':
    'the patient list: the Active view, the Archived view and the tag chips beside them (archive and restore WRITE the flag with .set, which is not this token)',
}

// ── The scan ─────────────────────────────────────────────────────────────────

interface Hooks {
  /** Route paths (relative to the mount) that name a patient. */
  paths: string[]
  /** A query read of a patient id, with the route that holds it. */
  queries: Array<{ route: string | null; key: string }>
  /** Snippets that read a patient id from a request body. */
  bodies: string[]
}

/** `app.get('/x'` and, across lines, `app.get(\n  '/x'`: the path is group 2. */
const REGISTRATION =
  /(?<![A-Za-z0-9_$])[A-Za-z0-9_$]+\.(?:get|post|put|patch|delete|all)\(\s*(['"`])(\/[^'"`]*)\1/g
/**
 * A route path that names a patient: a parameter called `:pid` or with "patient" anywhere in its name
 * (`:patientId`, `:patient_id`, `:forPatient`), or a parameter right after a `/patient/`, `/patients/`,
 * `/by-patient/`, `/for-patient/` or `/of-patient/` segment (`/patient-cases/:id` is a CASE id, not a door).
 */
const NAMES_A_PATIENT =
  /:(?:pid|[A-Za-z0-9_]*patient[A-Za-z0-9_]*)(?![A-Za-z0-9_])|\/(?:by-|for-|of-)?patients?\/:[A-Za-z]/i
const QUERY_READ = /\.quer(?:y|ies)\(\s*(['"`])(patientId|subjectId)\1\s*\)/g
const QUERY_DESTRUCTURE = /\{[^}]*\b(patientId|subjectId)\b[^}]*\}\s*=\s*c\.req\.query\(\)/g
/** `new URL(c.req.url).searchParams.get('patientId')` and the like. */
const SEARCH_PARAM_READ = /\.searchParams\.get\(\s*(['"`])(patientId|subjectId)\1\s*\)/g
/** `const q = c.req.query()`: the name the whole query object is kept under, read property by property below. */
const QUERY_OBJECT = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?c\.req\.query\(\)/g
const BODY_READS: RegExp[] = [
  /(?<![A-Za-z0-9_$.])(?:body|data|input|payload|parsed\.data)\??\.(?:patientId|subjectId)(?![A-Za-z0-9_$])/g,
  /(?<![A-Za-z0-9_$])(?:patientId|subjectId)\??\s*:\s*z\./g,
  /\{[^}]*\b(?:patientId|subjectId)\b[^}]*\}\s*=\s*(?:body|data|parsed\.data|await\s+c\.req\.json\(\))/g,
  /(?:form|formData)\.get\(\s*(['"`])(?:patientId|subjectId)\1\s*\)/g,
]

function hooksOf(text: string): Hooks {
  const code = withoutComments(text)
  const registrations = [...code.matchAll(REGISTRATION)].map((m) => ({
    index: m.index ?? 0,
    path: m[2],
  }))
  const routeBefore = (index: number) =>
    [...registrations].reverse().find((r) => r.index < index)?.path ?? null

  const queries: Hooks['queries'] = []
  for (const m of code.matchAll(QUERY_READ))
    queries.push({ route: routeBefore(m.index ?? 0), key: m[2] })
  for (const m of code.matchAll(QUERY_DESTRUCTURE))
    queries.push({ route: routeBefore(m.index ?? 0), key: m[1] })
  for (const m of code.matchAll(SEARCH_PARAM_READ))
    queries.push({ route: routeBefore(m.index ?? 0), key: m[2] })
  // `const q = c.req.query()` and then `q.patientId`, `q?.patientId` or `q['patientId']`.
  for (const object of code.matchAll(QUERY_OBJECT)) {
    const name = object[1]
    const read = new RegExp(
      `(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\??(?:\\.(patientId|subjectId)(?![\\w$])|\\[\\s*(['"\`])(patientId|subjectId)\\2\\s*\\])`,
      'g'
    )
    for (const m of code.matchAll(read))
      queries.push({ route: routeBefore(m.index ?? 0), key: m[1] ?? m[3] })
  }

  const bodies: string[] = []
  for (const re of BODY_READS) for (const m of code.matchAll(re)) bodies.push(m[0])

  return {
    paths: registrations.map((r) => r.path).filter((p) => NAMES_A_PATIENT.test(p)),
    queries,
    bodies,
  }
}

const ROUTES_DIR = join(BACKEND_SRC, 'routes')
const textCache = new Map<string, string>()
/** A file's source under backend/src; empty for a file that is gone, so a stale entry is reported, not a crash. */
function textOf(rel: string): string {
  let text = textCache.get(rel)
  if (text === undefined) {
    try {
      text = readFileSync(join(BACKEND_SRC, rel), 'utf8')
    } catch {
      text = ''
    }
    textCache.set(rel, text)
  }
  return text
}

/** Every route file with at least one door, with its hooks. */
function doorsFound(): Map<string, Hooks> {
  const found = new Map<string, Hooks>()
  for (const name of readdirSync(ROUTES_DIR).filter((n) => n.endsWith('.ts'))) {
    const hooks = hooksOf(textOf(`routes/${name}`))
    if (hooks.paths.length + hooks.queries.length + hooks.bodies.length > 0) found.set(name, hooks)
  }
  return found
}

const describeHooks = (h: Hooks) =>
  [
    h.paths.length ? `path ${[...new Set(h.paths)].join(', ')}` : '',
    h.queries.length
      ? `query ${[...new Set(h.queries.map((q) => `${q.key} on ${q.route ?? '?'}`))].join(', ')}`
      : '',
    h.bodies.length ? `body ${h.bodies.length} read(s) (${h.bodies[0]})` : '',
  ]
    .filter(Boolean)
    .join('; ')

const hasPathOrQuery = (h: Hooks) => h.paths.length + h.queries.length > 0

// ── Where each route file is mounted ─────────────────────────────────────────

/** Route file (`patients.ts`) → the prefixes `app.ts` mounts it under (`/api/patients`). */
function mountsOf(): Map<string, string[]> {
  const code = withoutComments(textOf('app.ts'))
  const fileOf = new Map<string, string>()
  for (const m of code.matchAll(
    /import\s+(?:\{([^}]*)\}|([A-Za-z0-9_$]+))\s+from\s+'\.\/routes\/([^']+)'/g
  )) {
    const names = m[1]
      ? m[1]
          .split(',')
          .map((n) =>
            (
              n
                .trim()
                .split(/\s+as\s+/)
                .pop() ?? ''
            ).trim()
          )
          .filter(Boolean)
      : [m[2]]
    for (const name of names) fileOf.set(name, `${m[3]}.ts`)
  }
  const mounts = new Map<string, string[]>()
  for (const m of code.matchAll(
    /(?<![A-Za-z0-9_$.])app\.route\(\s*'([^']+)'\s*,\s*([A-Za-z0-9_$]+)\s*\)/g
  )) {
    const file = fileOf.get(m[2])
    if (file) mounts.set(file, [...(mounts.get(file) ?? []), m[1]])
  }
  return mounts
}

let counter = 0
const uuid = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`

/** The URL of a route template with every `:param` filled by its own uuid, and which one is the patient. */
function filled(template: string): { url: string; patient: string | null } {
  const params: Array<{ name: string; id: string }> = []
  const url = template.replace(/:([A-Za-z0-9_]+)/g, (_all, name: string) => {
    const id = uuid()
    params.push({ name, id })
    return id
  })
  // The parameter named `patientId`, else one the scan took for a patient's by its name, else the first one.
  const patientParam =
    params.find((p) => p.name === 'patientId') ??
    params.find((p) => /^pid$|patient/i.test(p.name)) ??
    params[0]
  return { url, patient: patientParam?.id ?? null }
}

interface RealDoor {
  file: string
  kind: 'path' | 'query'
  template: string
  key?: string
}

/** Every path and query door of every file, as a full URL template under each prefix it is mounted at. */
function realDoors(found: Map<string, Hooks>, mounts: Map<string, string[]>): RealDoor[] {
  const doors: RealDoor[] = []
  const at = (prefix: string, route: string) => prefix + (route === '/' ? '' : route)
  for (const [file, hooks] of found) {
    for (const prefix of mounts.get(file) ?? []) {
      for (const path of hooks.paths) doors.push({ file, kind: 'path', template: at(prefix, path) })
      for (const q of hooks.queries)
        if (q.route) doors.push({ file, kind: 'query', template: at(prefix, q.route), key: q.key })
    }
  }
  return doors
}

const found = doorsFound()
const mounts = mountsOf()
const real = realDoors(found, mounts)
const noQuery = () => undefined

/** Why a file's classes do not match the doors it has (check d). */
function classProblems(file: string, door: FileDoors, hooks: Hooks): string[] {
  const problems: string[] = []
  const has = (c: DoorClass) => door.classes.includes(c)
  if (hasPathOrQuery(hooks) && !has('guarded') && !has('admin-only'))
    problems.push(
      `${file} has a path or query door (${describeHooks(hooks)}) and is neither guarded nor admin-only`
    )
  if (hooks.bodies.length > 0 && !has('body-keyed') && !has('admin-only'))
    problems.push(`${file} reads a patient id from a body and is neither body-keyed nor admin-only`)
  if (has('guarded') && !hasPathOrQuery(hooks))
    problems.push(`${file} is "guarded" but has no path or query door: drop the class`)
  if (has('body-keyed') && hooks.bodies.length === 0)
    problems.push(`${file} is "body-keyed" but reads no patient id from a body: drop the class`)
  if (has('admin-only') && !door.gate)
    problems.push(`${file} is "admin-only" and names no gate to count`)
  return problems
}

/**
 * What may be written after a door's URL, as `c.req.path` holds it: nothing, and a line terminator. A request
 * that ends in `%0A`, `%0D`, `%E2%80%A8` or `%E2%80%A9` reaches the guard DECODED (Hono decodes the path before the guard
 * reads it, so `c.req.path` holds a real line feed, carriage return, line separator or paragraph separator), so that is what is
 * appended here: the text `%0A` after an id would only make the segment a non-uuid, which no route serves.
 * `.` in a regex does not match a terminator, so a door whose tail was written `.*` read no patient while the
 * router still served it (review I-1 of B1): every real door must still be read with one at the end of its
 * path, the id's own segment included.
 */
const TAILS = [
  '',
  ...['%0A', '%0D', '%E2%80%A8', '%E2%80%A9'].map((encoded) => decodeURIComponent(encoded)),
]

type RequestReader = typeof patientIdsInRequest

/**
 * Why the guard cannot read the patient out of this door, or null when it can (check e). `reader` is the
 * guard's own reading of a request; a test passes a faulty one to see this check fail.
 */
function unreadDoor(
  file: string,
  d: RealDoor,
  reader: RequestReader = patientIdsInRequest
): string | null {
  const { url, patient } = filled(d.template)
  if (d.kind === 'path') {
    // The patient is the parameter named `patientId`, else the first one (`/patients/:id/sessions`).
    if (!patient) return `${file}: ${d.template} has no parameter to read a patient from`
    for (const tail of TAILS) {
      const read = reader(url + tail, noQuery)
      if (read.join() !== patient)
        return `${file}: ${d.template} → ${url}${JSON.stringify(tail).slice(1, -1)}: the guard reads ${read.join() || 'nothing'}, the patient is ${patient}. Add the door to PATIENT_DOORS / BY_PATIENT_PREFIXES in lib/patient-visibility.ts (a tail must be read with \`[\\s\\S]\`, never \`.\`)`
    }
    return null
  }
  // The id a query door reads is whatever the caller sends: the guard must find it under the key.
  const sent = uuid()
  const read = reader(url, (k) => (k === d.key ? [sent] : undefined))
  return read.join() === sent
    ? null
    : `${file}: ${d.template}?${d.key}= is not read by the guard (it finds ${read.join() || 'nothing'}). Add the list to QUERY_KEYED_LISTS in lib/patient-visibility.ts`
}

/**
 * Why a route of an `admin-only` file does not ask for an Administrator FIRST (check f), one message per
 * route. Each route is paired with its OWN gate: the first statement of its handler must be the gate. A count
 * of gates against a count of routes (what this was) passes for one route with no gate beside another with two.
 */
function adminGateProblems(file: string, code: string, gate: RegExp): string[] {
  const own = new RegExp(gate.source)
  const registrations = [...code.matchAll(REGISTRATION)]
  const problems: string[] = []
  registrations.forEach((m, i) => {
    const start = m.index ?? 0
    const segment = code.slice(start, registrations[i + 1]?.index ?? code.length)
    const arrow = /=>\s*\{/.exec(segment)
    const first = arrow
      ? (segment
          .slice(arrow.index + arrow[0].length)
          .split('\n')
          .find((line) => line.trim() !== '') ?? '')
      : ''
    if (!own.test(first))
      problems.push(
        `${file}: ${m[0]}…): its first statement is \`${first.trim() || 'nothing'}\`, not ${gate.source}`
      )
  })
  return problems
}

// ── Which files read patients, and what each does about an archived one (check i) ────────────────────────

/**
 * How a file that reads the `patients` table, or a patient relation, answers the rule "an archived patient is
 * visible only to an Administrator". DOORS lists only the files that take a patient id from the caller; this is
 * the widest net: EVERY file under routes/ and lib/ that reads patients (Task 8.20-B2b, Fix round 1, review M-3).
 *
 *   filtered     asks a helper of lib/patient-visibility.ts (`patientVisibleSql`, `visiblePatientsWhere`,
 *                `activePatientsOnly`, `canSeeArchivedPatients`) in its code: its lists, counts and by-id reads
 *                leave an archived patient to the Administrator. A FILE-level check: a file whose only call sits on
 *                one of two lists cannot be told from one that filters both (`access-management.ts` held a second,
 *                unfiltered list until the review of B2b): the per-route tests catch that, this check does not.
 *   population   a figure of the CURRENT patient population, or a to-do list of records to fix: active patients
 *                only, for everyone, the Administrator too (calls the same helpers). A count of ACTIVITY or HISTORY
 *                (visits, payments, registrations in a period) keeps archived patients: it records what happened.
 *   redacted     money rows that nest a patient: calls `redactArchivedPatient`.
 *   guarded      every read of a patient sits behind a door the guard closes (the file is `guarded` in DOORS).
 *   admin-only   every route asks the Administrator gate first (`gate`, paired with each route as check (f) does).
 *   outreach     has its own consent rule: calls `filterContactable`, `contactablePatientsWhere` or
 *                `getContactablePatientIds` (not opted out AND not archived).
 *   history      audit, SMS log, money rows by their own id, counts of what happened: the patient's NAME stays, by
 *                the owner's ruling (the till and the ledger must reconcile). Nothing in the code to assert.
 *   known-limit  body-keyed, id-keyed, outbound or admin tooling, ruled and named: the door needs the id of a
 *                hidden row, or the text goes to the patient it is for. Nothing in the code to assert.
 *
 * What the scan reads as a read (fix round 2, review M-1): `.from(patients)` and each join, `db.query.patients` and
 * `db.query['patients']`, `with: { patient }`, a raw `FROM` / `JOIN` of `patients`, `public.patients` or the
 * interpolated table (`FROM ${patients} p`), `getTableColumns(patients)`, and the table or the schema under another
 * name that the file's own imports give (`import { patients as patientsTable }`, live in routes/payment-plans.ts;
 * `import * as s` and then `s.patients`). A name an import brings in and the code never reads is no read.
 *
 * Known limits, not seen by the scan: a table named by a string held in a variable (`routes/diag.ts` counts rows per
 * table name: Administrator-only); a table held in a variable of the file's own (`const t = patients`,
 * `const { patients: t } = schema`) or imported dynamically; a relation under another key than `patient` (the schema
 * has 27 relations to patients, every one keyed `patient` today); a table in a comma join of a raw statement
 * (`FROM a, ${patients} p`, unless it is written `public.patients`). Not scanned at all: `src/services/` and
 * `src/rbac/` (nothing there names the table today), and `src/scripts/`, the dev seed and patch scripts an operator
 * runs by hand, never served by a route (`seed-test-logins.ts` reads `db.query.patients`; `patch-test-patient-phone.ts`
 * and `seed-doctor-dashboard.ts` write the table).
 */
type ReadsClass =
  | 'filtered'
  | 'population'
  | 'redacted'
  | 'guarded'
  | 'admin-only'
  | 'outreach'
  | 'history'
  | 'known-limit'
const READS_CLASSES: ReadsClass[] = [
  'filtered',
  'population',
  'redacted',
  'guarded',
  'admin-only',
  'outreach',
  'history',
  'known-limit',
]

interface ReadsPatients {
  class: ReadsClass
  /** One line: what the file reads and why the class is the honest one. */
  reason: string
  /** `admin-only`: matches once per route that asks for an Administrator. */
  gate?: RegExp
}

/**
 * Every file under `backend/src/routes` and `backend/src/lib` that reads patients, by its path under `backend/src`
 * (read one by one, 2026-11-23, Fix round 1). A file that starts to read patients is added here by whoever adds
 * the read, after asking: can a non-administrator get an archived patient's data out of it?
 *
 * LEFT UNCHANGED on purpose, as history or activity (the controller's ruling, Fix round 1): the quarterly
 * breakdown's monthly new-patient counts and the Executive Overview's visits today, 7-day average and status
 * breakdown (`routes/analytics.ts`), the perio entries per month (`analytics-clinical-extended.ts`) and the
 * retention figure (`analytics-specialist-extended.ts`; neither reads the patients table), the period report, the
 * digest, `countPendingConsents` and the financial analytics' top patients.
 */
const READS_PATIENTS: Record<string, ReadsPatients> = {
  'lib/appointment-reminders-service.ts': {
    class: 'known-limit',
    reason:
      'reads the ONE patient of a visit to build its reminder text: transactional, keyed by the visit (a texting door, ruled)',
  },
  'lib/comms-consent.ts': {
    class: 'outreach',
    reason:
      'where the outreach consent rule is written: contactablePatientsWhere (not opted out AND not archived) and getContactablePatientIds',
  },
  'lib/cron/jobs/aging-digest.ts': {
    class: 'history',
    reason:
      'the accounts-receivable e-mail to finance staff names the patients who owe most: overdue invoices are money rows, kept with the patient’s name',
  },
  'lib/cron/jobs/recare-batch.ts': {
    class: 'outreach',
    reason:
      'the nightly recall batch asks contactablePatientsWhere: a due plan of an archived patient queues nothing',
  },
  'lib/crm-autoqueue.ts': {
    class: 'outreach',
    reason: 'the CRM auto-queue candidates (birthdays, follow-ups) ask contactablePatientsWhere',
  },
  'lib/digest.ts': {
    class: 'history',
    reason:
      'the daily digest’s "new patients" block counts registrations in a window: a count of what happened, with no names, left unchanged by ruling',
  },
  'lib/google-calendar.ts': {
    class: 'known-limit',
    reason:
      'outbound: the calendar event of a visit carries the patient’s name and e-mail to Google, left by ruling',
  },
  'lib/google-contacts-service.ts': {
    class: 'known-limit',
    reason: 'outbound: the Google Contacts sync reads patients to copy them, left by ruling',
  },
  'lib/lab-sms.ts': {
    class: 'known-limit',
    reason:
      'composeLabUpdateMessage reads the ONE patient of a lab case to text them, and takes no viewer: the two routes that call it (sms-preview, notify-patient) ask the visibility rule first (labCaseVisibleTo, Task 8.21-E), the lib does not, so a later caller of it must ask the rule itself',
  },
  'lib/patient-name.ts': {
    class: 'known-limit',
    reason:
      'the name-uniqueness check (archived patients included, by design): a refusal tells the caller a patient of that name exists',
  },
  'lib/patient-visibility.ts': {
    class: 'filtered',
    reason:
      'where the rule is written (visiblePatientsWhere, patientVisibleSql, activePatientsOnly) and the guard’s patient lookup',
  },
  'lib/payment-confirmation-sms.ts': {
    class: 'known-limit',
    reason:
      'reads the ONE patient of a payment event to text the confirmation: transactional, keyed by the payment',
  },
  'lib/payment-plan-detail.ts': {
    class: 'history',
    reason:
      'a payment plan by its own id is money history kept with the patient’s name; it reads the archived flag so payment-plans.ts can cut an archived patient down to name and code',
  },
  'lib/payment-service.ts': {
    class: 'filtered',
    reason:
      'getPatientsWithCredit (the refund list) takes hideArchivedPatients, required, and asks activePatientsOnly',
  },
  'lib/pending-consents-service.ts': {
    class: 'filtered',
    reason:
      'getPendingConsents takes hideArchivedPatients, required, in all three scopes (activePatientsOnly); the digest’s countPendingConsents states false: the clinic’s whole figure, no names',
  },
  'lib/period-report-service.ts': {
    class: 'history',
    reason:
      'the period report counts what happened (new patients, visits, plan payments with the patient’s name): activity and history, left unchanged by ruling',
  },
  'lib/received-payments.ts': {
    class: 'history',
    reason:
      'the daily report’s payment rows carry the patient’s name: money rows kept with the name (the till must reconcile)',
  },
  'lib/reminder-text-check.ts': {
    class: 'known-limit',
    reason:
      'reads the name of the patient a staff-made reminder or recall text is for, by the id in the body (a body-keyed door, ruled)',
  },
  'lib/scheduler.ts': {
    class: 'outreach',
    reason:
      'the birthday text is filtered by the outreach rule (filterContactable); the booked-visit reminder stages read their visit’s patient and are transactional, never filtered',
  },
  'routes/access-management.ts': {
    class: 'filtered',
    reason:
      'both lists of patients, the combined table and GET /patients, ask visiblePatientsWhere (the combined table was found unfiltered in Fix round 1, I-3)',
  },
  'routes/aging-report.ts': {
    class: 'history',
    reason:
      'the receivables aging report: overdue invoices by patient, money rows kept with the patient’s name (the ruling for money rows, by analogy)',
  },
  'routes/analytics-crm.ts': {
    class: 'population',
    reason:
      'the patient-app funnel (total, enabled, active in the period) counts active patients only, for everyone; the message and reminder counts above it are activity and stay',
  },
  'routes/analytics-data-integrity.ts': {
    class: 'population',
    reason:
      'the patient completeness scorecard and the late-arriving rows (a to-do list of records to check) leave archived patients out for everyone; the sync and appointment scorecards are activity and stay',
  },
  'routes/analytics.ts': {
    class: 'population',
    reason:
      'the patient analytics page and the Executive Overview’s data-completeness ratio count active patients only, for everyone; LEFT as history or activity: the quarterly new-patient counts, and the Overview’s visits today, 7-day average and status breakdown',
  },
  'routes/app-payments.ts': {
    class: 'history',
    reason:
      'the patient-app payment confirmations list: money rows kept with the patient’s name and code',
  },
  'routes/appointment-workflow.ts': {
    class: 'known-limit',
    reason:
      'visit-keyed doors (check-in, send-confirmation, paid-total) and the public confirm page by token read the visit’s patient: keyed by the visit, ruled',
  },
  'routes/appointments.ts': {
    class: 'filtered',
    reason:
      'the calendar, the list view and a visit by its id ask patientVisibleSql; the bell asks the condition for everyone (B2a)',
  },
  'routes/clinic-ledger.ts': {
    class: 'redacted',
    reason:
      'the outstanding list is money history kept with the patient’s name: an archived patient is cut down to name and code for a non-administrator',
  },
  'routes/consent-forms.ts': {
    class: 'filtered',
    reason:
      'the signed forms, a form by its id and "Consent due" ask patientVisibleSql and the service’s hideArchivedPatients',
  },
  'routes/crm.ts': {
    class: 'outreach',
    reason:
      'the audience builder and the CRM lists ask contactablePatientsWhere (not opted out AND not archived)',
  },
  'routes/dashboard.ts': {
    class: 'filtered',
    reason:
      'every Overview count, card and alert leaves archived patients out for EVERYONE (activePatientsOnly), the administrator included',
  },
  'routes/database.ts': {
    class: 'admin-only',
    gate: /await checkAdmin\(c\)/g,
    reason:
      'the table export, import and clear routes all ask checkAdmin first (its table registry names patients)',
  },
  'routes/email.ts': {
    class: 'outreach',
    reason:
      'both e-mail doors ask the outreach rule (filterContactable for the listed recipients, contactablePatientsWhere for an audience)',
  },
  'routes/financial-analytics.ts': {
    class: 'history',
    reason:
      'top patients by revenue (name, code, revenue): money rows kept with the name, left unchanged by ruling',
  },
  'routes/insurance-claims.ts': {
    class: 'filtered',
    reason:
      'the claims list asks patientVisibleSql: an archived patient’s claims are the Administrator’s',
  },
  'routes/insurance.ts': {
    class: 'filtered',
    reason:
      'the reconciliation list asks patientVisibleSql (the money doors are also Administrator-only while Insurance is off)',
  },
  'routes/invoices.ts': {
    class: 'redacted',
    reason:
      'the invoice list and an invoice by its id are money history kept with the patient’s name: an archived patient is cut down to name and code',
  },
  'routes/kiosk.ts': {
    class: 'filtered',
    reason:
      'the two patient lookups and both writes refuse archived patients for everyone (activePatientsOnly): the kiosk operator is never an Administrator',
  },
  'routes/labs.ts': {
    class: 'filtered',
    reason:
      'the case list, a case by its id and every other door that names a case or a photo by its id ask patientVisibleSql; "Lab bills to pay" keeps every bill and answers patient: null and patientId: null for an archived patient; paying a bill (clear-expense) asks nothing and answers no patient',
  },
  'routes/ledger-adjustments.ts': {
    class: 'admin-only',
    gate: /await requireAdmin\(c\)/g,
    reason: 'every route asks requireAdmin first',
  },
  'routes/medical-records.ts': {
    class: 'filtered',
    reason: 'the list, the notes-to-write list and a record by its id ask patientVisibleSql',
  },
  'routes/ortho-consent.ts': {
    class: 'filtered',
    reason: 'the orthodontic patients’ list asks visiblePatientsWhere',
  },
  'routes/patient-auth.ts': {
    class: 'known-limit',
    reason:
      'the patient app’s own sign-in (the profiles on the caller’s trusted phone): patient sessions are not staff, the app is unchanged (ruling 5)',
  },
  'routes/patient-cases.ts': {
    class: 'filtered',
    reason: 'the case list, the prescriptions list and a case by its id ask patientVisibleSql',
  },
  'routes/patient-reminders.ts': {
    class: 'filtered',
    reason: 'the Overview’s feed of patient reminders asks patientVisibleSql',
  },
  'routes/patient-statements.ts': {
    class: 'guarded',
    reason:
      'the statement list and the new statement read the patient inside GET and POST /patient/:patientId, which the guard closes; a statement by its own id carries the name only (a known limit)',
  },
  'routes/patients.ts': {
    class: 'filtered',
    reason:
      'the list refuses the Archived view to a non-administrator and leaves archived patients out of the Active view; every /:id route is guarded',
  },
  'routes/payment-plans.ts': {
    class: 'redacted',
    reason:
      'plans and the Payments page’s lists are money history kept with the patient’s name: an archived patient is cut down to name and code; the Overview’s overdue list is filtered',
  },
  'routes/payments.ts': {
    class: 'redacted',
    reason:
      'the payments table and a receipt are money history kept with the name (an archived patient is cut down to name and code); the refund list is filtered through the service',
  },
  'routes/recare.ts': {
    class: 'filtered',
    reason: 'the recall plans list asks patientVisibleSql',
  },
  'routes/reminders.ts': {
    class: 'filtered',
    reason:
      'the payment reminder reads its patient through visiblePatientsWhere: an archived one is the route’s own "Patient not found"',
  },
  'routes/reports-injection.ts': {
    class: 'known-limit',
    reason:
      'publishes the patient_records section to the reports database: permission-gated admin tooling, PII-scoped before it leaves',
  },
  'routes/reports.ts': {
    class: 'history',
    reason:
      'the waivers report names the patient of each waived invoice: money rows kept with the name',
  },
  'routes/scheduled-reminders.ts': {
    class: 'filtered',
    reason: 'the reminders list asks patientVisibleSql (a reminder with no patient stays)',
  },
  'routes/seed.ts': {
    class: 'admin-only',
    gate: /await checkAdmin\(c\)/g,
    reason: 'development only (a 404 elsewhere), and every route asks checkAdmin first',
  },
  'routes/sms.ts': {
    class: 'outreach',
    reason:
      'outreach sends ask filterContactable and the lists ask contactablePatientsWhere; the SMS log is history, kept with the patient’s name',
  },
  'routes/sync-preview.ts': {
    class: 'filtered',
    reason:
      'the medical-record list, a record by its id and the Patient item ask patientVisibleSql / visiblePatientsWhere (found unfiltered in Fix round 1, I-2)',
  },
  'routes/sync.ts': {
    class: 'known-limit',
    reason:
      'the database-to-database patient sync copies rows across as they are: permission-gated (data_sync), held only by the Administrator’s bundles',
  },
  'routes/treatment-plans.ts': {
    class: 'filtered',
    reason:
      'the plans and estimates list, a plan by its id and a plan item by its id ask patientVisibleSql',
  },
  'routes/website-bookings.ts': {
    class: 'filtered',
    reason:
      'the bookings list and the convert door ask patientVisibleSql: a booking linked to an archived patient is the Administrator’s (the raw read only numbers a new patient’s code)',
  },
  'routes/worklist.ts': {
    class: 'filtered',
    reason:
      'loadVisits, behind both lenses, hides an archived patient’s visits and standalone estimates from a non-administrator',
  },
  'routes/xrays.ts': {
    class: 'filtered',
    reason:
      'the list, an X-ray by its id and the share door ask patientVisibleSql (a share link holds only the ids that were found)',
  },
}

/** `import { a, patients as patientsTable, b } from '…'`: the members of a named import, across lines. */
const NAMED_IMPORT = /\bimport\s+(?:type\s+)?(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\b/g
/** `import * as s from '…'`: the schema under a name of the file's own. */
const NAMESPACE_IMPORT = /\bimport\s+(?:type\s+)?\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\b/g

/**
 * The names a file gives the patients table and the schema's namespace: `patients` and `schema` always (what the
 * routes call them), then every `import { patients as patientsTable }` alias and every `import * as s` namespace the
 * file declares (fix round 2, review M-1: `routes/payment-plans.ts` imports the table as `patientsTable`). A name an
 * import brings in and the code never reads is no read.
 */
function patientsNames(code: string): { tables: string[]; namespaces: string[] } {
  const tables = new Set(['patients'])
  const namespaces = new Set(['schema'])
  for (const m of code.matchAll(NAMED_IMPORT))
    for (const member of m[1].split(',')) {
      const alias = /^\s*(?:type\s+)?patients\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(member)
      if (alias) tables.add(alias[1])
    }
  for (const m of code.matchAll(NAMESPACE_IMPORT)) namespaces.add(m[1])
  return { tables: [...tables], namespaces: [...namespaces] }
}

/**
 * What reading the patients table, or a patient relation, looks like in code (comments already taken out), by the
 * names the file gives them. Each form has a name of its own: a self-test asks for a text by the form that must see
 * it, so a form that goes blind cannot hide behind another that sees the same text.
 */
function patientReadForms({
  tables,
  namespaces,
}: ReturnType<typeof patientsNames>): Array<[string, RegExp]> {
  const oneOf = (names: string[]) => `(?:${names.map((n) => n.replace(/\$/g, '\\$')).join('|')})`
  // The table as the file writes it: `patients`, `schema.patients`, `s.patients` or its alias.
  const table = `(?:${oneOf(namespaces)}\\.)?${oneOf(tables)}`
  return [
    [
      'from/join(patients)',
      new RegExp(
        `\\.(?:from|innerJoin|leftJoin|rightJoin|fullJoin|crossJoin)\\(\\s*${table}(?![A-Za-z0-9_$])`
      ),
    ],
    ['db.query.patients', /\.query\.patients\b/],
    ['db.query[patients]', /\.query\[\s*(['"`])patients\1\s*\]/],
    [
      'schema.patients',
      new RegExp(`(?<![A-Za-z0-9_$.])${oneOf(namespaces)}\\.patients(?![A-Za-z0-9_$])`),
    ],
    ['patient: true', /(?<![A-Za-z0-9_$.])patient\s*:\s*true\b/],
    [
      'patient: { columns | with | where',
      /(?<![A-Za-z0-9_$.])patient\s*:\s*\{\s*(?:columns|with|where)\b/,
    ],
    [
      'raw FROM / JOIN patients',
      /(?:\bFROM|\bJOIN)\s+(?:"?public"?\.)?"?patients"?(?![A-Za-z0-9_])/i,
    ],
    [
      'raw FROM / JOIN interpolated patients',
      new RegExp(`(?:\\bFROM|\\bJOIN)\\s+\\$\\{\\s*${table}\\s*\\}`, 'i'),
    ],
    ['public.patients', /(?<![A-Za-z0-9_$.])"?public"?\s*\.\s*"?patients"?(?![A-Za-z0-9_$])/i],
    ['getTableColumns(patients)', new RegExp(`getTableColumns\\(\\s*${table}\\s*\\)`)],
  ]
}

/** `with: { ... patient: ... }`, nested blocks included: a relational read names the relation, not the table. */
function relationNamesPatient(code: string): boolean {
  for (const m of code.matchAll(/\bwith\s*:\s*\{/g)) {
    const from = (m.index ?? 0) + m[0].length
    let depth = 1
    let at = from
    while (at < code.length && depth > 0) {
      if (code[at] === '{') depth++
      else if (code[at] === '}') depth--
      at++
    }
    if (/(?<![A-Za-z0-9_$.])patient\s*:/.test(code.slice(from, at - 1))) return true
  }
  return false
}

/** The ways a file reads patients, by name (none: it does not). Comments are not code. */
function patientReads(text: string): string[] {
  const code = withoutComments(text)
  const hits = patientReadForms(patientsNames(code))
    .filter(([, re]) => re.test(code))
    .map(([name]) => name)
  if (relationNamesPatient(code)) hits.push('with: { patient }')
  return hits
}

/** What an `outreach` file must call: the outreach consent rule (not opted out AND not archived). */
const OUTREACH_CALL =
  /(?<![A-Za-z0-9_$.])(?:filterContactable|contactablePatientsWhere|getContactablePatientIds)\s*\(/

/** Why a file's class is not true of its code (empty when it is). `doors` is DOORS, to cross-check `guarded`. */
function readsClassProblems(
  file: string,
  entry: ReadsPatients,
  text: string,
  doors: Record<string, FileDoors> = DOORS
): string[] {
  if (!READS_CLASSES.includes(entry.class)) return [`${file}: "${entry.class}" is not a class`]
  const code = withoutComments(text)
  const problems: string[] = []
  if (entry.reason.length < 20)
    problems.push(`${file}: say what it reads and why the class is the honest one`)
  const asks = (re: RegExp, what: string) => {
    if (!re.test(code))
      problems.push(`${file} is classed ${entry.class} but its code never calls ${what}`)
  }
  switch (entry.class) {
    case 'filtered':
    case 'population':
      asks(
        VISIBILITY_HELPER_CALL,
        'patientVisibleSql, visiblePatientsWhere, activePatientsOnly or canSeeArchivedPatients'
      )
      break
    case 'redacted':
      asks(REDACTION_CALL, 'redactArchivedPatient')
      break
    case 'outreach':
      asks(OUTREACH_CALL, 'filterContactable, contactablePatientsWhere or getContactablePatientIds')
      break
    case 'admin-only':
      if (entry.gate) problems.push(...adminGateProblems(file, code, entry.gate))
      else problems.push(`${file} is "admin-only" and names no gate to count`)
      break
    case 'guarded':
      if (!doors[file.split('/').pop() ?? '']?.classes.includes('guarded'))
        problems.push(`${file} is classed guarded here, but it is not "guarded" in DOORS`)
      break
    case 'history':
    case 'known-limit':
      break
  }
  return problems
}

/**
 * Check (i): every file that reads patients is classified, every entry still reads them, and every class is
 * true of its file. `files` is path under backend/src → text; a test passes synthetic ones.
 */
function readsPatientsProblems(
  files: Record<string, string>,
  table: Record<string, ReadsPatients>,
  doors: Record<string, FileDoors> = DOORS
): string[] {
  const problems: string[] = []
  for (const [file, text] of Object.entries(files)) {
    const hits = patientReads(text)
    if (hits.length > 0 && !(file in table))
      problems.push(
        `${file} reads patients (${hits.join(', ')}) and nobody has classified it against the archived-patient rule: add it to READS_PATIENTS with a class and a reason`
      )
  }
  for (const [file, entry] of Object.entries(table)) {
    const text = files[file]
    if (text === undefined || patientReads(text).length === 0) {
      problems.push(
        `${file} is in READS_PATIENTS but no longer reads patients (or is gone): remove the entry`
      )
      continue
    }
    problems.push(...readsClassProblems(file, entry, text, doors))
  }
  return problems
}

/** Every file under routes/ and lib/, by its path under backend/src. */
function routeAndLibFiles(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const full of sourceFiles()) {
    const rel = relative(BACKEND_SRC, full).split(sep).join('/')
    if (rel.startsWith('routes/') || rel.startsWith('lib/')) out[rel] = readFileSync(full, 'utf8')
  }
  return out
}

// ── Route registrations with a path the scan cannot read (check a2) ────────────────────────────────────────

/** A Hono instance a file declares, whatever it is called: `const app = new Hono<HonoEnv>()`. */
const HONO_INSTANCE = /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*(?::\s*[^=;]+?)?=\s*new Hono\b/g
/** A receiver that already registers a route with a literal path: `app.get('/x'`. */
const LITERAL_REGISTRAR =
  /(?<![A-Za-z0-9_$])([A-Za-z0-9_$]+)\.(?:get|post|put|patch|delete|all)\(\s*(['"`])\//g

/**
 * The names a file registers routes on: every name ending in `App`, every `new Hono` instance it declares (a route
 * file may call its instance `app`, `hrPhase2` or `internalCron`: review M-4 of B2b) and every receiver that already
 * registers a literal path. Any receiver at all would count every `map.get(key)` of the file as a route.
 */
function routeReceivers(code: string): string[] {
  const names = new Set<string>()
  for (const m of code.matchAll(HONO_INSTANCE)) names.add(m[1])
  for (const m of code.matchAll(LITERAL_REGISTRAR)) names.add(m[1])
  return [...names]
}

/** How many route registrations a file makes, and how many of them have a string-literal path. */
function routeCallCounts(text: string): { all: number; literal: number } {
  const code = withoutComments(text)
  const who = ['[A-Za-z0-9_$]*App', ...routeReceivers(code).map((n) => n.replace(/\$/g, '\\$'))]
  const call = `(?<![A-Za-z0-9_$])(?:${who.join('|')})\\.(?:get|post|put|patch|delete|all)\\(`
  return {
    all: [...code.matchAll(new RegExp(call, 'g'))].length,
    literal: [...code.matchAll(new RegExp(`${call}\\s*(['"\`])\\/`, 'g'))].length,
  }
}

/** The files with a route whose path is not a string literal: a door could hide in a constant. */
function filesWithHiddenRoutes(files: Record<string, string>): string[] {
  return Object.entries(files)
    .filter(([, text]) => {
      const { all, literal } = routeCallCounts(text)
      return all !== literal
    })
    .map(([name]) => name)
}

// ── Route registrations on a receiver the scan cannot read (check a2, by construction) ─────────────────────

/** The methods a Hono route is registered with. */
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'on'])

interface Registration {
  /** The call as written, shortened: `router.get(…)`. */
  call: string
  /** Whether the receiver is one the scan knows: a name ending `App`, or a router the file declares `new Hono`. */
  readable: boolean
}

/**
 * Every route registration of a file: a call of a route method with two arguments or more (a path and a handler;
 * a Map's `get`, `headers.get`, `searchParams.get`, drizzle's `db.delete(table)` and `Promise.all(list)` take one),
 * with whether its receiver is one the scan knows. Read from the syntax tree, not from a pattern: a chain, a cast, a
 * property or a call in front of the method has no name to look up, and is never readable.
 */
function routeRegistrations(text: string): Registration[] {
  const declared = new Set([...withoutComments(text).matchAll(HONO_INSTANCE)].map((m) => m[1]))
  const source = ts.createSourceFile(
    'routes.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  const found: Registration[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ROUTE_METHODS.has(node.expression.name.text) &&
      node.arguments.length >= 2
    ) {
      const receiver = node.expression.expression
      found.push({
        call: `${receiver.getText(source).replace(/\s+/g, ' ').slice(0, 60)}.${node.expression.name.text}(…)`,
        readable:
          ts.isIdentifier(receiver) && (/App$/.test(receiver.text) || declared.has(receiver.text)),
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/**
 * The registrations of the given files made on a receiver the scan cannot read, as `file: call`, and how many
 * registrations were looked at. `files` is path → text; a test passes synthetic ones.
 */
function unreadableRegistrationsIn(files: Record<string, string>): {
  registered: number
  unreadable: string[]
} {
  let registered = 0
  const unreadable: string[] = []
  for (const [file, text] of Object.entries(files))
    for (const r of routeRegistrations(text)) {
      registered++
      if (!r.readable) unreadable.push(`${file}: ${r.call}`)
    }
  return { registered, unreadable }
}

/** The registrations of ONE file made on a receiver the scan cannot read (empty: there are none). */
const unreadableRegistrations = (text: string): string[] =>
  unreadableRegistrationsIn({ 'x.ts': text }).unreadable

// ── The option that leaves archived patients out of a list (check j) ──────────────────────────────────────

/** The files that declare the option which tells a list (or a service that builds one) to leave archived patients out. */
const REQUIRED_OPTION_FILES = [
  'routes/labs.ts',
  'routes/xrays.ts',
  'routes/payment-plans.ts',
  'lib/pending-consents-service.ts',
  'lib/payment-service.ts',
]
const OPTIONAL_OPTION = /(?<![A-Za-z0-9_$.])hideArchivedPatients\s*\?\s*:/
const REQUIRED_OPTION = /(?<![A-Za-z0-9_$.])hideArchivedPatients\s*:\s*boolean\b/

/**
 * Why the option is not required (Fix round 1, M-2): optional, a caller that forgot it would list every archived
 * patient and nothing would say so; TypeScript fails a caller that does not state it only while it is required.
 */
function optionProblems(files: Record<string, string>): string[] {
  const problems: string[] = []
  for (const [file, text] of Object.entries(files))
    if (OPTIONAL_OPTION.test(withoutComments(text)))
      problems.push(
        `${file} declares hideArchivedPatients as optional (\`?:\`): make it a required property, so a caller that forgets it fails to compile`
      )
  for (const file of REQUIRED_OPTION_FILES)
    if (!REQUIRED_OPTION.test(withoutComments(files[file] ?? '')))
      problems.push(
        `${file} no longer declares \`hideArchivedPatients: boolean\` (required): the option that leaves archived patients out of a list is gone or renamed`
      )
  return problems
}

// ── The checks ───────────────────────────────────────────────────────────────

describe('every route file that takes a patient id has been reviewed against the archived-patient rule', () => {
  it('the scan can see each way a door appears (so it cannot go blind)', () => {
    const doors: Array<[string, keyof Hooks]> = [
      ["xApp.get('/patient/:patientId', async (c) => {})", 'paths'],
      ["xApp.get(\n  '/:patientId/summary',\n  async () => {}\n)", 'paths'],
      ["xApp.post('/patients/:id/revoke', async (c) => {})", 'paths'],
      ["xApp.get('/x', async (c) => { const p = c.req.query('patientId') })", 'queries'],
      ["xApp.get('/x', async (c) => { const p = c.req.query('subjectId') })", 'queries'],
      ["xApp.get('/x', async (c) => { const { a, patientId } = c.req.query() })", 'queries'],
      ['const id = body.patientId', 'bodies'],
      ['const id = parsed.data.patientId', 'bodies'],
      ['const id = body?.subjectId', 'bodies'],
      ['const schema = z.object({ patientId: z.string().uuid() })', 'bodies'],
      ['const { patientId, lines } = await c.req.json()', 'bodies'],
      ['const { patientId } = parsed.data', 'bodies'],
      ["const id = form.get('subjectId')", 'bodies'],
      // Review M-3b of B1: doors the first scan could not see.
      ["xApp.get('/:pid', async (c) => {})", 'paths'],
      ["xApp.get('/:pid/summary', async (c) => {})", 'paths'],
      ["xApp.get('/by-patient/:id', async (c) => {})", 'paths'],
      ["xApp.get('/for-patient/:id/notes', async (c) => {})", 'paths'],
      ["xApp.get('/of-patient/:id', async (c) => {})", 'paths'],
      ["xApp.get('/:patient_id/rows', async (c) => {})", 'paths'],
      ["xApp.get('/x/:forPatient', async (c) => {})", 'paths'],
      ["xApp.get('/:PatientUuid', async (c) => {})", 'paths'],
      [
        "xApp.get('/x', async (c) => { const q = c.req.query(); const p = q.patientId })",
        'queries',
      ],
      [
        "xApp.get('/x', async (c) => { const q = c.req.query(); const p = q?.subjectId })",
        'queries',
      ],
      [
        "xApp.get('/x', async (c) => { const params = c.req.query(); const p = params['patientId'] })",
        'queries',
      ],
      [
        "xApp.get('/x', async (c) => { const p = new URL(c.req.url).searchParams.get('patientId') })",
        'queries',
      ],
      ['xApp.get(\'/x\', async (c) => { const p = url.searchParams.get("subjectId") })', 'queries'],
    ]
    for (const [text, kind] of doors) expect(hooksOf(text)[kind].length, text).toBeGreaterThan(0)

    const notDoors = [
      "xApp.get('/payments/:id', async (c) => {})",
      "xApp.get('/patient-cases/:id', async (c) => {})",
      "xApp.get('/health', async (c) => {})",
      "const flag = c.req.query('doctorId')",
      'const id = payments.patientId',
      'const id = row.patientId',
      'patientId: invoices.patientId,',
      "// xApp.get('/patient/:patientId') and body.patientId and c.req.query('patientId')",
      '/* const id = body.patientId */',
      "formData.get('file')",
      // ...and what the wider hooks must still leave alone.
      "xApp.get('/patient-sessions/:sessionId', async (c) => {})",
      "xApp.get('/patients-with-credit', async (c) => {})",
      "xApp.get('/rapid/:id', async (c) => {})",
      "xApp.get('/:pidgin', async (c) => {})",
      "xApp.get('/x', async (c) => { const q = c.req.query(); const s = q.status })",
      "xApp.get('/x', async (c) => { const q = c.req.query(); return q })",
      "xApp.get('/x', async (c) => { const other = {}; const p = other.patientId })",
      "xApp.get('/x', async (c) => { const v = new URL(raw).searchParams.get('v') })",
      "xApp.get('/x', async (c) => { const t = url.searchParams.get('token') })",
    ]
    for (const text of notDoors) {
      const h = hooksOf(text)
      expect(h.paths.length + h.queries.length + h.bodies.length, text).toBe(0)
    }
  })

  it('the route that holds a query read is the registration before it', () => {
    const [q] = hooksOf(
      "xApp.get('/first', async () => {})\nxApp.get('/second', async (c) => { c.req.query('patientId') })\nxApp.get('/third', async () => {})"
    ).queries
    expect(q).toEqual({ route: '/second', key: 'patientId' })
  })

  it('reads the whole route directory and every mount in app.ts', () => {
    expect(readdirSync(ROUTES_DIR).length).toBeGreaterThan(100)
    // The scan finds the doors that exist (35 files, 42 path doors and 8 query doors when this was written):
    // a scan that found a handful would make every check below true for nothing.
    expect(found.size).toBeGreaterThan(30)
    expect(real.filter((d) => d.kind === 'path').length).toBeGreaterThan(35)
    expect(real.filter((d) => d.kind === 'query').length).toBeGreaterThanOrEqual(8)
    expect(mounts.get('patients.ts')).toEqual(['/api/patients'])
    expect(mounts.get('payments.ts')).toEqual(['/api/payments'])
    expect(mounts.get('insurance.ts')).toEqual(['/api/insurance'])
  })

  it('the checks fail for the faults they exist for (a synthetic door each time)', () => {
    const why = 'a synthetic door for this test, only'
    const hooks = (over: Partial<Hooks>): Hooks => ({ paths: [], queries: [], bodies: [], ...over })

    // (e) a door the guard cannot read: a path outside the table, a prefix not in the list, a list or a key
    // the query table does not name, a path with no parameter. And the ones it can read, as the control.
    const door = (over: Partial<RealDoor>): RealDoor => ({
      file: 'x.ts',
      kind: 'path',
      template: '/api/payments/patient/:patientId',
      ...over,
    })
    expect(unreadDoor('x.ts', door({}))).toBeNull()
    expect(unreadDoor('x.ts', door({ template: '/api/patients/:id/summary' }))).toBeNull()
    expect(unreadDoor('x.ts', door({ template: '/api/payments/for/:patientId' }))).toMatch(
      /the guard reads nothing/
    )
    expect(unreadDoor('x.ts', door({ template: '/api/brand-new/patient/:patientId' }))).toMatch(
      /the guard reads nothing/
    )
    expect(unreadDoor('x.ts', door({ template: '/api/payments/patient' }))).toMatch(
      /no parameter to read a patient from/
    )
    expect(
      unreadDoor('x.ts', door({ kind: 'query', template: '/api/appointments', key: 'patientId' }))
    ).toBeNull()
    expect(
      unreadDoor('x.ts', door({ kind: 'query', template: '/api/brand-new', key: 'patientId' }))
    ).toMatch(/is not read by the guard/)
    expect(
      unreadDoor('x.ts', door({ kind: 'query', template: '/api/appointments', key: 'patient' }))
    ).toMatch(/is not read by the guard/)

    // (d) a class that does not match the doors: no class for a path, query or body door, and a class
    // with no door to stand on.
    const guarded: FileDoors = { classes: ['guarded'], why }
    const bodyKeyed: FileDoors = { classes: ['body-keyed'], why }
    expect(classProblems('x.ts', guarded, hooks({ paths: ['/patient/:patientId'] }))).toEqual([])
    expect(
      classProblems('x.ts', bodyKeyed, hooks({ paths: ['/patient/:patientId'] }))
    ).toHaveLength(
      2 // not guarded, and "body-keyed" with no body read
    )
    expect(
      classProblems(
        'x.ts',
        { classes: ['history'], why },
        hooks({ queries: [{ route: '/', key: 'patientId' }] })
      )
    ).toHaveLength(1)
    expect(classProblems('x.ts', guarded, hooks({ bodies: ['body.patientId'] }))).toHaveLength(2)
    expect(classProblems('x.ts', bodyKeyed, hooks({ bodies: ['body.patientId'] }))).toEqual([])
    expect(
      classProblems(
        'x.ts',
        { classes: ['admin-only'], why },
        hooks({ paths: ['/patient/:patientId'] })
      )
    ).toEqual(['x.ts is "admin-only" and names no gate to count'])
  })

  it('(e) fails for a door whose tail the guard reads only without a line terminator (review I-1 and M-3d of B1)', () => {
    // The guard as it was before the fix: a tail written `.*`, which stops at a line terminator.
    const naive: RequestReader = (path, query) => {
      const m = /^\/api\/payments\/patient\/([^/]+)(?:\/.*)?$/.exec(path)
      return m ? patientIdsInRequest(`/api/payments/patient/${m[1]}`, query) : []
    }
    const credit: RealDoor = {
      file: 'x.ts',
      kind: 'path',
      template: '/api/payments/patient/:patientId/credit',
    }

    // The real guard reads it with every tail; the faulty one reads nothing once a terminator ends the path.
    expect(unreadDoor('x.ts', credit)).toBeNull()
    const problem = unreadDoor('x.ts', credit, naive)
    expect(problem).toMatch(/the guard reads nothing/)
    expect(problem).toMatch(/\\n|\\r|\\u2028|\\u2029/)
    // A guard blind ONLY to the paragraph separator (U+2029, `%E2%80%A9`) reads every other tail, and fails the
    // check on that one alone (review M-4 of B2b).
    const blindToParagraphSeparators: RequestReader = (path, query) => {
      const m = /^\/api\/payments\/patient\/([^/]+)(?:\/[^\u2029]*)?$/.exec(path)
      return m ? patientIdsInRequest(`/api/payments/patient/${m[1]}`, query) : []
    }
    expect(unreadDoor('x.ts', credit, blindToParagraphSeparators)).toMatch(
      /the guard reads nothing/
    )
    // The tails are nothing and the four terminators, decoded as Hono hands them to the guard: and the check
    // asks every one of them.
    expect(TAILS).toEqual([
      '',
      '\n',
      '\r',
      String.fromCharCode(0x2028),
      String.fromCharCode(0x2029),
    ])
  })

  it('(f) pairs each route of an admin-only file with its OWN gate, as its first statement', () => {
    const gate = /await requireAdmin\(c\)/g
    const asks = 'const { error } = await requireAdmin(c)\n  if (error) return error\n'
    const route = (path: string, body: string) =>
      `xApp.get('${path}', async (c) => {\n  ${body}\n})\n`

    // Every route gated first: no problem.
    expect(adminGateProblems('x.ts', route('/a', asks) + route('/b', asks), gate)).toEqual([])

    // One route with two gates beside one with none: 2 routes and 2 gates, which a count passed. Paired, it fails
    // and names the route with no gate.
    const unevenly =
      route('/a', `${asks}  const again = await requireAdmin(c)`) +
      route('/b', 'const rows = await db.select()')
    expect([...unevenly.matchAll(gate)]).toHaveLength(2)
    const problems = adminGateProblems('x.ts', unevenly, gate)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("xApp.get('/b'")

    // A gate that comes after a read is not the first statement.
    const late = route('/c', `const rows = await db.select()\n  ${asks}`)
    expect(adminGateProblems('x.ts', late, gate)).toHaveLength(1)
    // A route with no handler body at all.
    expect(adminGateProblems('x.ts', "xApp.get('/d', handler)\n", gate)).toHaveLength(1)
  })

  it('names a known class and a reason for every file', () => {
    for (const [file, door] of Object.entries(DOORS)) {
      expect(door.classes.length, `${file}: name at least one class`).toBeGreaterThan(0)
      for (const c of door.classes) expect(CLASSES, `${file}: ${c}`).toContain(c)
      expect(
        door.why.length,
        `${file}: say which doors it has and why each class applies`
      ).toBeGreaterThan(20)
    }
  })

  it('(a) every route file with a patient-keyed door is listed, with a class', () => {
    const unlisted = [...found]
      .filter(([file]) => !(file in DOORS))
      .map(([file, hooks]) => `routes/${file}: ${describeHooks(hooks)}`)
    expect(
      unlisted,
      `a route that takes a patient id from the caller: classify it against the rule "an archived patient is visible only to an Administrator" and add it to DOORS in this test (a path or query door also needs a line in the guard's table, lib/patient-visibility.ts):\n${unlisted.join('\n')}`
    ).toEqual([])
  })

  it('(a) every route of a route file is registered with a string path, so the scan sees every path (review M-3b: a path built from a constant; M-4: a file whose Hono instance is not called *App)', () => {
    // A path that is a constant, or an expression, is no literal the scan can read: a door could hide in it.
    // The check sees the fault: a path in a constant, or built from one.
    expect(routeCallCounts("xApp.get('/a', h)\nxApp.post(\n  '/b',\n  h\n)")).toEqual({
      all: 2,
      literal: 2,
    })
    expect(routeCallCounts('xApp.get(PATH, h)')).toEqual({ all: 1, literal: 0 })
    expect(routeCallCounts("xApp.get(basePath + '/a', h)")).toEqual({ all: 1, literal: 0 })
    expect(routeCallCounts('// xApp.get(PATH, h)\nconst m = map.get(key)')).toEqual({
      all: 0,
      literal: 0,
    })
    // Review M-4 of B2b: a route file whose Hono instance is not called `*App` (`app`, `hrPhase2`, `internalCron`).
    expect(routeCallCounts('const app = new Hono<HonoEnv>()\napp.get(PATH, h)')).toEqual({
      all: 1,
      literal: 0,
    })
    expect(routeCallCounts("const hrPhase2 = new Hono()\nhrPhase2.get(BASE + '/a', h)")).toEqual({
      all: 1,
      literal: 0,
    })
    expect(
      routeCallCounts(
        "export const internalCron = new Hono<HonoEnv>()\ninternalCron.post('/run', h)"
      )
    ).toEqual({ all: 1, literal: 1 })
    // A receiver that registers a literal path elsewhere in the file is a route receiver too...
    expect(routeCallCounts("router.get('/a', h)\nrouter.post(PATH, h)")).toEqual({
      all: 2,
      literal: 1,
    })
    // ...and a Map's get() is none.
    expect(
      routeCallCounts("const m = new Map()\nm.get(key)\nconst o = new Hono()\no.get('/x', h)")
    ).toEqual({ all: 1, literal: 1 })
    expect(
      filesWithHiddenRoutes({
        'a.ts': 'app.get(PATH, h)\napp.post("/x", h)',
        'b.ts': "app.get('/ok', h)",
      })
    ).toEqual(['a.ts'])

    const hidden = filesWithHiddenRoutes(
      Object.fromEntries(
        readdirSync(ROUTES_DIR)
          .filter((name) => name.endsWith('.ts'))
          .map((name) => [name, textOf(`routes/${name}`)])
      )
    )
    expect(
      hidden,
      `a route registered with a path that is not a string literal: the scan cannot see whether it names a patient. Write the path out:\n${hidden.join('\n')}`
    ).toEqual([])
  })

  it('(a2) every route registration is made on a receiver the scan can read: a name ending in App, or a router the file declares with new Hono (fix round 2, review M-2)', () => {
    // The check above finds a file's receivers by NAME, so a file that names its router in a way it does not know
    // could register a door with a constant path and nothing would count it. This one holds by construction: every
    // call of a route method with a path and a handler (two arguments or more: a Map's get, headers.get,
    // searchParams.get, drizzle's db.delete(table) and Promise.all(list) take one) is made on a plain identifier
    // that ends in App or that the same file declares with `new Hono`. None of the shapes below exists in routes/
    // today; each one must be reported.
    const blind: Array<[string, string]> = [
      [
        'a factory-built router',
        "import { makeRouter } from './x'\nconst router = makeRouter()\nconst P = '/patient/:patientId'\nrouter.get(P, handler)\n",
      ],
      ['a chain on the constructor', 'export const routes = new Hono().get(P, handler)\n'],
      ['a second call of a chain', "const app = new Hono()\napp.get('/ok', h).post(P, h)\n"],
      ['a cast around the constructor', 'const r = (new Hono() as Hono<HonoEnv>)\nr.get(P, h)\n'],
      ['a cast at the call', 'const app = new Hono()\n;(app as Hono<HonoEnv>).get(P, h)\n'],
      ['a class field', 'class Routes { api = new Hono(); mount() { this.api.get(P, h) } }\n'],
      ['a property of an object', 'const routes = { admin: new Hono() }\nroutes.admin.get(P, h)\n'],
      ['an element of a list', 'const routers = [new Hono()]\nrouters[0].post(P, h)\n'],
      [
        'a second router, from a factory, beside a normal one',
        "const app = new Hono()\napp.get('/ok', h)\nconst sub = createSub()\nsub.get(P, h)\n",
      ],
      ['a method name given to on()', "const router = makeRouter()\nrouter.on('GET', P, h)\n"],
    ]
    for (const [what, code] of blind) expect(unreadableRegistrations(code), what).toHaveLength(1)

    // The shapes the routes use, and what is no registration at all, are not reported.
    const fine = [
      "const app = new Hono<HonoEnv>()\napp.get('/a', h)\napp.post(PATH, h)\napp.all('*', mw, h)",
      "const hrPhase2 = new Hono()\nhrPhase2.get(BASE + '/a', h)",
      "export const internalCron = new Hono<HonoEnv>()\ninternalCron.post('/run', h)",
      "const xApp = createApp()\nxApp.get(P, h)\nxApp.delete('/:id', mw, h)",
      "const icd10CodesApp = new Hono()\nicd10CodesApp.get('/x', h)",
      'const router: Hono<HonoEnv> = new Hono<HonoEnv>()\nrouter.get(P, h)',
      // One argument: a lookup or a delete by key, not a registration.
      'const m = new Map()\nm.get(key)\nm.delete(key)\ncache.get(key)',
      "const t = headers.get('x')\nconst q = url.searchParams.get('q')\nconst f = formData.get('file')\nparams.get('x')",
      'await Promise.all([a, b])\nawait db.delete(patients)\nawait tx.delete(x).where(y)',
      // Another method, a comment and a string.
      "c.req.header('x')\nc.set('user', u)\nm.set(k, v)",
      "// router.get(P, h)\nconst s = 'router.get(P, h)'",
    ]
    for (const code of fine) expect(unreadableRegistrations(code), code).toEqual([])
    // A readable registration is still counted, so the live floor below is not blind either.
    expect(routeRegistrations("const app = new Hono()\napp.get('/a', h)\nm.get(key)")).toEqual([
      { call: 'app.get(…)', readable: true },
    ])

    // Over several files: the count, and the file that holds each unreadable call.
    expect(
      unreadableRegistrationsIn({
        'routes/a.ts': "const app = new Hono()\napp.get('/a', h)\napp.post(P, h)",
        'routes/b.ts': 'const router = makeRouter()\nrouter.get(P, h)',
      })
    ).toEqual({ registered: 3, unreadable: ['routes/b.ts: router.get(…)'] })

    // The routes themselves.
    const { registered, unreadable } = unreadableRegistrationsIn(
      Object.fromEntries(
        readdirSync(ROUTES_DIR)
          .filter((n) => n.endsWith('.ts'))
          .map((n) => [`routes/${n}`, textOf(`routes/${n}`)])
      )
    )
    // 1036 registrations in 130 files when this was written: a scan that found a handful proves nothing.
    expect(registered).toBeGreaterThan(900)
    expect(
      unreadable,
      `a route registered on a receiver the scan cannot read, so check (a2) and the door scan may not see its path. Declare the router in the file as \`const x = new Hono<HonoEnv>()\` (or name it ...App) and register on it directly; a call that only looks like a registration (a path and a handler) should take one argument:\n${unreadable.join('\n')}`
    ).toEqual([])
  })

  it('(c) every listed file still has a door', () => {
    const stale = Object.keys(DOORS).filter((file) => !found.has(file))
    expect(
      stale,
      `listed, but no longer takes a patient id from the caller (or is gone): remove the entry:\n${stale.join('\n')}`
    ).toEqual([])
  })

  it('(d) each class matches the doors the file has', () => {
    const problems = Object.entries(DOORS).flatMap(([file, door]) => {
      const hooks = found.get(file)
      return hooks ? classProblems(file, door, hooks) : []
    })
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('(e) the guard reads the patient out of every real path and query door of a guarded file', () => {
    const problems: string[] = []
    for (const [file, door] of Object.entries(DOORS)) {
      if (!door.classes.includes('guarded')) continue
      const doors = real.filter((d) => d.file === file)
      if (!mounts.has(file)) {
        problems.push(`${file}: app.ts does not mount it under a prefix this test can read`)
        continue
      }
      if (doors.length === 0) problems.push(`${file}: no path or query door found to check`)
      for (const d of doors) {
        const problem = unreadDoor(file, d)
        if (problem) problems.push(problem)
      }
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('(f) the guard’s table names no door that no route has', () => {
    const pathDoors = real.filter((d) => d.kind === 'path')
    const queryDoors = real.filter((d) => d.kind === 'query')
    const problems: string[] = []

    for (const prefix of BY_PATIENT_PREFIXES) {
      if (!pathDoors.some((d) => d.template.startsWith(`/api/${prefix}/patient/:`)))
        problems.push(`BY_PATIENT_PREFIXES: /api/${prefix}/patient/:id is no route`)
    }
    for (const list of QUERY_KEYED_LISTS) {
      for (const key of list.keys) {
        if (!queryDoors.some((d) => d.template === list.path && d.key === key))
          problems.push(`QUERY_KEYED_LISTS: ${list.path}?${key}= is read by no route`)
      }
    }
    for (const door of PATIENT_DOORS) {
      const urls = pathDoors.map((d) => filled(d.template).url)
      if (!urls.some((url) => door.re.test(url)))
        problems.push(`PATIENT_DOORS: "${door.name}" matches no route`)
    }
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('(f) every route of an admin-only file asks for an Administrator, first', () => {
    let checked = 0
    for (const [file, door] of Object.entries(DOORS)) {
      if (!door.classes.includes('admin-only') || !door.gate) continue
      const code = withoutComments(textOf(`routes/${file}`))
      expect([...code.matchAll(REGISTRATION)].length, `${file} registers routes`).toBeGreaterThan(0)
      const problems = adminGateProblems(file, code, door.gate)
      expect(problems, problems.join('\n')).toEqual([])
      checked++
    }
    expect(checked, 'an admin-only file to check (ledger-adjustments.ts)').toBeGreaterThanOrEqual(1)
  })

  it('(g) the scan for a visibility helper sees a call, and not a mention, an import or a look-alike', () => {
    for (const code of [
      'where: patientVisibleSql(appointments.patientId, user),',
      'const visible = visiblePatientsWhere(user)',
      'conditions.push(activePatientsOnly())',
      'patientVisibleSql (appointments.patientId, null)',
      'hideArchivedPatients: !canSeeArchivedPatients(user),',
    ])
      expect(VISIBILITY_HELPER_CALL.test(withoutComments(code)), code).toBe(true)

    for (const code of [
      "import { patientVisibleSql } from '../lib/patient-visibility'",
      '// where: patientVisibleSql(appointments.patientId, user)',
      '/* activePatientsOnly() */',
      'const myPatientVisibleSql = 1',
      'x.patientVisibleSql(a, b)',
      'visiblePatientsWhereAll(user)',
      'canSeeArchivedPatientsToo(user)',
      "import { canSeeArchivedPatients } from '../lib/patient-visibility'",
    ])
      expect(VISIBILITY_HELPER_CALL.test(withoutComments(code)), code).toBe(false)
  })

  it('(g) every list-filtered file, and every door-less file that filters, calls a visibility helper', () => {
    const filtered = [
      ...Object.entries(DOORS)
        .filter(([, door]) => door.classes.includes('list-filtered'))
        .map(([file]) => file),
      ...Object.keys(FILTERED_WITHOUT_A_DOOR),
    ]
    expect(filtered.length, 'the files B2a and B2b finished').toBeGreaterThanOrEqual(22)

    const problems = filtered.filter(
      (file) => !VISIBILITY_HELPER_CALL.test(withoutComments(textOf(`routes/${file}`)))
    )
    expect(
      problems,
      `a file classed list-filtered (or listed in FILTERED_WITHOUT_A_DOOR) no longer asks patientVisibleSql, visiblePatientsWhere, activePatientsOnly or canSeeArchivedPatients: its lists, counts and by-id reads show an archived patient to everyone again:\n${problems.join('\n')}`
    ).toEqual([])
  })

  it('(h) the scan for the redaction sees a call, and not a mention, an import or a look-alike', () => {
    for (const code of [
      'patient: redactArchivedPatient(row.patient, user),',
      'const shown = redactArchivedPatient (row, null)',
    ])
      expect(REDACTION_CALL.test(withoutComments(code)), code).toBe(true)

    for (const code of [
      "import { redactArchivedPatient } from '../lib/patient-visibility'",
      '// patient: redactArchivedPatient(row.patient, user)',
      'x.redactArchivedPatient(row, user)',
      'redactArchivedPatientAll(rows, user)',
    ])
      expect(REDACTION_CALL.test(withoutComments(code)), code).toBe(false)
  })

  it('(h) every redacted file, and every door-less file that redacts, calls redactArchivedPatient', () => {
    const redacting = [
      ...Object.entries(DOORS)
        .filter(([, door]) => door.classes.includes('redacted'))
        .map(([file]) => file),
      ...Object.keys(REDACTED_WITHOUT_A_DOOR),
    ]
    expect(redacting.length, 'the money files B2b redacted').toBeGreaterThanOrEqual(4)

    const problems = redacting.filter(
      (file) => !REDACTION_CALL.test(withoutComments(textOf(`routes/${file}`)))
    )
    expect(
      problems,
      `a file classed redacted (or listed in REDACTED_WITHOUT_A_DOOR) no longer calls redactArchivedPatient: its money rows send an archived patient's whole row (phone, date of birth, the archived flags) to a non-administrator again:\n${problems.join('\n')}`
    ).toEqual([])
  })

  it('a door-less file that filters or redacts is not also in DOORS (it would have a door to classify), and every one exists', () => {
    for (const file of [
      ...Object.keys(FILTERED_WITHOUT_A_DOOR),
      ...Object.keys(REDACTED_WITHOUT_A_DOOR),
    ]) {
      expect(file in DOORS, `${file} takes a patient id from the caller: move it to DOORS`).toBe(
        false
      )
      expect(textOf(`routes/${file}`).length, `${file} is gone: remove the entry`).toBeGreaterThan(
        0
      )
    }
  })

  it('no file is left waiting for Task 8.20-B2b: the class list-pending-B2 is gone, and no entry holds it', () => {
    expect(CLASSES as string[]).not.toContain('list-pending-B2')
    const waiting = Object.entries(DOORS)
      .filter(([, door]) => (door.classes as string[]).includes('list-pending-B2'))
      .map(([file]) => file)
    expect(
      waiting,
      `Task 8.20-B2b finished every file that waited: classify each as list-filtered (it filters), history (money rows kept with the patient's name) or redacted:\n${waiting.join('\n')}`
    ).toEqual([])
  })
})

describe('who sees an archived patient is decided in one place', () => {
  const PATTERN = /(?<![A-Za-z0-9_.$])patients\s*\.\s*archived(?![A-Za-z0-9_$])/
  const where = (file: string) => relative(BACKEND_SRC, file).split(sep).join('/')

  it('the scan can see the column named, and not a mention of it', () => {
    for (const line of [
      'where: eq(patients.archived, false),',
      '  archived: patients.archived,',
      'and(eq(patients.doNotContact, false), eq(patients.archived, false))',
      'eq( patients . archived , true)',
    ])
      expect(PATTERN.test(line), line).toBe(true)

    for (const line of [
      'if (composed.patient.archived)',
      '.filter((a) => !a.patient?.archived)',
      'const flag = row.patients.archived',
      '.set({ archived: true })',
      'eq(invoices.archived, false)',
      'const mypatients = 1; mypatients.archived',
    ])
      expect(PATTERN.test(line), line).toBe(false)
    expect(
      codeLines('// eq(patients.archived, false) is why this helper exists\nconst x = 1').some(
        (l) => PATTERN.test(l.text)
      )
    ).toBe(false)
  })

  it('no backend file other than the ones named reads `patients.archived`', () => {
    const readers = sourceFiles()
      .filter((file) => codeLines(readFileSync(file, 'utf8')).some((l) => PATTERN.test(l.text)))
      .map(where)
      .sort()
    const unexpected = readers.filter((file) => !(file in ARCHIVED_COLUMN_READERS))
    expect(
      unexpected,
      `ask visiblePatientsWhere / patientVisibleSql / activePatientsOnly from lib/patient-visibility.ts instead (or, for a new legitimate reader, add it to ARCHIVED_COLUMN_READERS with its reason):\n${unexpected.join('\n')}`
    ).toEqual([])
  })

  it('every file named still reads it, and lib/patient-visibility.ts is where the rule is written', () => {
    const readers = new Set(
      sourceFiles()
        .filter((file) => codeLines(readFileSync(file, 'utf8')).some((l) => PATTERN.test(l.text)))
        .map(where)
    )
    for (const file of Object.keys(ARCHIVED_COLUMN_READERS))
      expect(readers.has(file), `${file} no longer reads patients.archived: remove its entry`).toBe(
        true
      )
    expect(textOf('lib/patient-visibility.ts')).toContain('export function visiblePatientsWhere(')
    expect(textOf('lib/patient-visibility.ts')).toContain('export function activePatientsOnly(')
  })
})

describe('every route and lib file that reads patients has been classified against the archived-patient rule', () => {
  const files = routeAndLibFiles()

  it('(i) the scan sees each way a file reads patients, and not a look-alike, a mention or a write', () => {
    const reads = [
      'db.select().from(patients).where(x)',
      'db.select().from(schema.patients)',
      'q.innerJoin(patients, eq(patients.id, a.patientId))',
      'q.leftJoin(patients, eq(patients.id, a.patientId))',
      'q.rightJoin(patients, eq(patients.id, a.patientId))',
      'const p = await db.query.patients.findFirst({ where })',
      'const p = await tx.query.patients.findMany()',
      'with: { patient: true }',
      'const REL = { patient: true } as const',
      'with: { patient: { columns: { name: true } } }',
      'with: { vendor: { columns: { id: true } }, patient: { columns: { name: true } } }',
      'with: { appointment: { with: { patient: true } } }',
      // Only the relation scan sees these: the relation's own options are a name, not an object literal.
      'with: { vendor: true, patient: LAB_PATIENT }',
      'with: { appointment: { with: { patient: ASK } } }',
      'db.execute(sql`SELECT 1 FROM patients p WHERE p.id = x`)',
      'sql`LEFT JOIN patients p ON p.id = i."patientId"`',
      'sql`select name from "patients" where id = 1`',
      'const cols = getTableColumns(patients)',
      'patients: schema.patients,',
    ]
    for (const code of reads) expect(patientReads(code).length, code).toBeGreaterThan(0)

    const notReads = [
      'db.select().from(patientSessions)',
      'db.select().from(patientWallets).where(x)',
      'q.innerJoin(patientTagLinks, eq(a, b))',
      'await db.update(patients).set({ name })',
      'await db.insert(patients).values(row)',
      'await db.delete(patients)',
      '// db.select().from(patients) is how it used to read',
      '/* with: { patient: true } */',
      'const patientsCount = 3',
      'with: { vendor: true }',
      'with: { vendor: { columns: { id: true } } }',
      'with: { vendor: { columns: { id: true } }, doctor: DOCTOR_ASK }',
      'const x = payments.patientId',
      'sql`SELECT 1 FROM patient_tags`',
      "const message = 'Deleted from the list'",
    ]
    for (const code of notReads) expect(patientReads(code), code).toEqual([])
  })

  it('(i) the scan sees a table imported under another name, a namespace under another name and the raw forms of a statement (fix round 2, review M-1)', () => {
    /** A file that imports the table under another name, as routes/payment-plans.ts does. */
    const aliased = (use: string, members = 'patients as patientsTable') =>
      `import { eq } from 'drizzle-orm'\nimport { ${members} } from '../db/schema'\n${use}`
    /** A file that imports the whole schema under a name of its own. */
    const namespaced = (use: string, name = 's') =>
      `import * as ${name} from '../db/schema'\n${use}`
    /** `${name}`, as a statement writes a table into its text (spelled out here, so the text is no template). */
    const hole = (name: string) => `\${${name}}`

    // [the form the file must be seen as, the text of ONE file]: each form on its own, and named, so a scan that
    // lost one of them cannot hide behind another that sees the same text.
    const reads: Array<[string, string]> = [
      // A table imported under another name, read through from and each join, in one line and across lines.
      [
        'from/join(patients)',
        aliased(
          'const [p] = await db.select().from(patientsTable).where(eq(patientsTable.id, id))'
        ),
      ],
      [
        'from/join(patients)',
        aliased('q.innerJoin(patientsTable, eq(patientsTable.id, a.patientId))'),
      ],
      [
        'from/join(patients)',
        aliased('q.leftJoin(patientsTable, eq(patientsTable.id, a.patientId))'),
      ],
      [
        'from/join(patients)',
        aliased('q.rightJoin(\n  patientsTable,\n  eq(patientsTable.id, a.patientId)\n)'),
      ],
      ['from/join(patients)', aliased('q.fullJoin(pt, on)', 'patients as pt')],
      // ...among other members, over several lines, beside a type member and with a trailing comma.
      [
        'from/join(patients)',
        aliased('db.select().from(rows)', 'invoices, patients as rows, payments'),
      ],
      [
        'from/join(patients)',
        "import {\n  invoices,\n  type NewPatient,\n  patients as patientRows,\n} from '../db/schema'\nawait db.select().from(patientRows)",
      ],
      ['getTableColumns(patients)', aliased('const cols = getTableColumns(patientsTable)')],
      // The schema under another name: `s.patients`, wherever it is named.
      ['schema.patients', namespaced('const rows = await db.select().from(s.patients)')],
      ['schema.patients', namespaced('where: eq(tables.patients.id, id)', 'tables')],
      ['schema.patients', namespaced('const id = s.patients.id')],
      ['getTableColumns(patients)', namespaced('const cols = getTableColumns(s.patients)')],
      // A raw statement that interpolates the table into FROM or JOIN, with or without an alias.
      [
        'raw FROM / JOIN interpolated patients',
        `SELECT p.id FROM ${hole('patients')} p WHERE p.archived = false`,
      ],
      [
        'raw FROM / JOIN interpolated patients',
        `select 1 from ${hole('patients')} ${hole('ARCHIVED_PATIENT')} where x`,
      ],
      [
        'raw FROM / JOIN interpolated patients',
        `SELECT 1 FROM ${hole('a')} LEFT JOIN ${hole('patients')} ON ${hole('patients')}.id = ${hole('a')}.pid`,
      ],
      ['raw FROM / JOIN interpolated patients', `SELECT 1 FROM ${hole('schema.patients')} p`],
      [
        'raw FROM / JOIN interpolated patients',
        aliased(`SELECT 1 FROM ${hole('pt')} p`, 'patients as pt'),
      ],
      [
        'raw FROM / JOIN interpolated patients',
        namespaced(`SELECT 1 FROM ${hole('s.patients')} p`),
      ],
      // The table named with its schema.
      ['raw FROM / JOIN patients', 'SELECT 1 FROM public.patients p'],
      ['raw FROM / JOIN patients', 'SELECT 1 FROM "public"."patients" p'],
      [
        'raw FROM / JOIN patients',
        'SELECT 1 FROM appointments a JOIN public.patients p ON p.id = a."patientId"',
      ],
      // `public.patients` in a position that is not FROM or JOIN (a comma join): seen by its own form.
      [
        'public.patients',
        'SELECT 1 FROM appointments a, public.patients p WHERE p.id = a."patientId"',
      ],
      // A relational read by a quoted key.
      ['db.query[patients]', "const p = await db.query['patients'].findFirst({ where })"],
      ['db.query[patients]', 'const p = await db.query["patients"].findMany()'],
      ['db.query[patients]', 'const p = await tx.query[`patients`].findFirst()'],
    ]
    const missed = reads
      .filter(([form, code]) => !patientReads(code).includes(form))
      .map(([form, code]) => `${form}  ←  ${JSON.stringify(code)}`)
    expect(missed, `a way of reading patients the scan cannot see:\n${missed.join('\n')}`).toEqual(
      []
    )

    // What none of them may turn into: a name imported and never read, a write through an alias, a name nothing
    // imports, a look-alike, and a mention in a comment.
    const notReads = [
      aliased('export const x = 1'),
      aliased('await db.select().from(invoices)', 'patients as patientsTable, invoices'),
      namespaced('export const y = s.invoices'),
      aliased('await db.update(patientsTable).set({ name })'),
      aliased('await db.insert(patientsTable).values(row)'),
      aliased('await db.delete(patientsTable)'),
      aliased('await db.select().from(patientsTableOld)'),
      aliased('await db.select().from(other.patientsTable)'),
      "// import { patients as patientsTable } from '../db/schema'\nawait db.select().from(patientsTable)",
      'await db.select().from(patientsTable)',
      aliased('await db.select().from(ps)', 'patientSessions as ps'),
      namespaced('await db.select().from(s.patientSessions)'),
      `SELECT 1 FROM ${hole('patientsCount')}`,
      `SELECT 1 FROM ${hole('patientTags')} t`,
      'SELECT 1 FROM public.patient_tags',
      "const t = 'public.patients_archive'",
      "const rows = await db.query['patientSessions'].findMany()",
      `Removed from ${hole('patientsCount')} patients`,
      `// SELECT 1 FROM ${hole('patients')} p, public.patients and db.query["patients"]`,
    ]
    const wrong = notReads
      .map((code) => [patientReads(code), code] as const)
      .filter(([hits]) => hits.length > 0)
      .map(([hits, code]) => `${hits.join(', ')}  ←  ${JSON.stringify(code)}`)
    expect(
      wrong,
      `a file the scan takes for a reader and is not one:\n${wrong.join('\n')}`
    ).toEqual([])
  })

  it('(i) fails for a file that reads patients and is not classified, and for an entry that no longer reads them', () => {
    const entry: ReadsPatients = {
      class: 'history',
      reason: 'a synthetic entry for this test, only',
    }
    const reader = 'export const x = db.select().from(patients)'

    // A file that reads patients and is in no table.
    const unlisted = readsPatientsProblems({ 'routes/new.ts': reader }, {})
    expect(unlisted).toHaveLength(1)
    expect(unlisted[0]).toContain('routes/new.ts')
    expect(unlisted[0]).toMatch(/nobody has classified it against the archived-patient rule/)
    // Listed, and classed history (nothing in the code to assert): fine.
    expect(readsPatientsProblems({ 'routes/new.ts': reader }, { 'routes/new.ts': entry })).toEqual(
      []
    )
    // A file that reads nothing is no problem, and a mention in a comment is no read.
    expect(readsPatientsProblems({ 'routes/quiet.ts': 'export const x = 1' }, {})).toEqual([])
    expect(
      readsPatientsProblems(
        { 'routes/c.ts': '// db.select().from(patients)\nexport const x = 1' },
        {}
      )
    ).toEqual([])
    // An entry whose file no longer reads patients, and one whose file is gone.
    const stale = readsPatientsProblems(
      { 'routes/quiet.ts': 'export const x = 1' },
      { 'routes/quiet.ts': entry }
    )
    expect(stale).toHaveLength(1)
    expect(stale[0]).toMatch(/no longer reads patients/)
    expect(readsPatientsProblems({}, { 'routes/gone.ts': entry })[0]).toMatch(
      /no longer reads patients \(or is gone\)/
    )
  })

  it('(i) fails for a class that is not true of the file’s code', () => {
    const read = 'db.select().from(patients)'
    const as = (
      cls: ReadsClass,
      extra: Partial<ReadsPatients> = {}
    ): Record<string, ReadsPatients> => ({
      'routes/x.ts': { class: cls, reason: 'a synthetic entry for this test, only', ...extra },
    })
    const problems = (code: string, cls: ReadsClass, extra: Partial<ReadsPatients> = {}) =>
      readsPatientsProblems({ 'routes/x.ts': code }, as(cls, extra), {})

    // filtered and population need a visibility helper CALL: not an import, not a comment.
    for (const cls of ['filtered', 'population'] as const) {
      expect(problems(read, cls), cls).toHaveLength(1)
      expect(problems(`${read}\nwhere(patientVisibleSql(a.patientId, user))`, cls), cls).toEqual([])
      expect(problems(`${read}\nconst v = activePatientsOnly()`, cls), cls).toEqual([])
      expect(problems(`import { patientVisibleSql } from './x'\n${read}`, cls), cls).toHaveLength(1)
      expect(problems(`${read}\n// patientVisibleSql(a, b)`, cls), cls).toHaveLength(1)
    }
    // redacted needs the redaction call.
    expect(problems(read, 'redacted')).toHaveLength(1)
    expect(problems(`${read}\nredactArchivedPatient(row.patient, user)`, 'redacted')).toEqual([])
    // outreach needs the consent rule.
    expect(problems(read, 'outreach')).toHaveLength(1)
    expect(problems(`${read}\nawait filterContactable(db, rows)`, 'outreach')).toEqual([])
    expect(problems(`${read}\nwhere(contactablePatientsWhere())`, 'outreach')).toEqual([])
    // admin-only needs a gate, paired with each route as its first statement.
    expect(problems(read, 'admin-only')).toEqual([
      'routes/x.ts is "admin-only" and names no gate to count',
    ])
    const gate = /await requireAdmin\(c\)/g
    const gated = `xApp.get('/a', async (c) => {\n  const { error } = await requireAdmin(c)\n  ${read}\n})`
    expect(problems(gated, 'admin-only', { gate })).toEqual([])
    const ungated = `xApp.get('/a', async (c) => {\n  ${read}\n})`
    expect(problems(ungated, 'admin-only', { gate })).toHaveLength(1)
    // guarded must be guarded in DOORS too.
    expect(readsPatientsProblems({ 'routes/x.ts': read }, as('guarded'), {})).toHaveLength(1)
    expect(
      readsPatientsProblems({ 'routes/x.ts': read }, as('guarded'), {
        'x.ts': { classes: ['guarded'], why: 'a synthetic door for this test, only' },
      })
    ).toEqual([])
    // An unknown class and a missing reason.
    expect(problems(read, 'nonsense' as ReadsClass)[0]).toMatch(/is not a class/)
    expect(problems(read, 'history', { reason: 'short' })[0]).toMatch(/say what it reads/)
  })

  it('(i) reads every file under routes/ and lib/ and finds the readers (a scan that found a handful would prove nothing)', () => {
    expect(Object.keys(files).length).toBeGreaterThan(200)
    const readers = Object.entries(files).filter(([, text]) => patientReads(text).length > 0)
    // 62 files read patients when this was written.
    expect(readers.length).toBeGreaterThanOrEqual(55)
    expect(Object.keys(READS_PATIENTS).length).toBeGreaterThanOrEqual(55)
  })

  it('(i) every route and lib file that reads patients is classified, and every class is true of its file', () => {
    const problems = readsPatientsProblems(files, READS_PATIENTS)
    expect(
      problems,
      `a file reads patients and nobody has classified it against the rule "an archived patient is visible only to an Administrator" (add it to READS_PATIENTS with a class and a reason), or a class is no longer true of its file:\n${problems.join('\n')}`
    ).toEqual([])
  })

  it('(j) the option that leaves archived patients out of a list is required wherever it is declared (review M-2)', () => {
    const ok = Object.fromEntries(
      REQUIRED_OPTION_FILES.map((file) => [file, 'interface O { hideArchivedPatients: boolean }'])
    )
    expect(optionProblems(ok)).toEqual([])

    // Optional again: the check names the file.
    const optional = optionProblems({
      ...ok,
      'routes/labs.ts': 'interface O { hideArchivedPatients?: boolean }',
    })
    expect(optional.some((p) => p.includes('routes/labs.ts') && /optional/.test(p))).toBe(true)
    // A new declaration somewhere else, optional too.
    expect(
      optionProblems({ ...ok, 'routes/new.ts': 'type O = { hideArchivedPatients?: boolean }' })
    ).toHaveLength(1)
    // A mention in a comment is no declaration.
    expect(optionProblems({ ...ok, 'routes/x.ts': '// hideArchivedPatients?: boolean' })).toEqual(
      []
    )
    // Gone or renamed in one of the four.
    expect(
      optionProblems({ ...ok, 'lib/payment-service.ts': 'interface O { hide: boolean }' })
    ).toHaveLength(1)
  })

  it('(j) in the real files, the option that leaves archived patients out is a required property', () => {
    const problems = optionProblems(files)
    expect(problems, problems.join('\n')).toEqual([])
  })
})

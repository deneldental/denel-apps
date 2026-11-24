/**
 * Task 8.20-B1 — `lib/patient-visibility.ts`: an archived patient is visible only to an Administrator.
 *
 * Pins the module's pure parts: who may see archived patients, the two SQL forms of the rule (one for a
 * query on `patients`, one for a child table keyed by a patient id) and the one condition that leaves
 * archived patients out for EVERYONE (the Overview's counts and alerts, Task 8.20-B2), how a patient id is
 * read out of a request (every spelling Postgres reads as a uuid), and what the module must never do
 * (import `lib/rbac`). The middleware and the doors it guards are tests/unit/archived-patient-guard.test.ts;
 * every route file that names a patient is tests/unit/patient-doors-are-reviewed.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { appointments } from '../../src/db/schema'
import {
  activePatientsOnly,
  canSeeArchivedPatients,
  isGuardExempt,
  normalizePatientId,
  patientIdsInRequest,
  patientVisibleSql,
  visiblePatientsWhere,
} from '../../src/lib/patient-visibility'
import { BACKEND_SRC, withoutComments } from './_source-scan'

const dialect = new PgDialect()
const render = (condition: unknown) => dialect.sqlToQuery(condition as never)

const ADMIN = { roleId: 'admin' }
const RECEPTIONIST = { roleId: 'receptionist' }
const NOT_ADMINISTRATORS: Array<[string, { roleId?: string | null } | null | undefined]> = [
  ['a receptionist', RECEPTIONIST],
  ['a doctor', { roleId: 'doctor' }],
  ['a lab technician', { roleId: 'lab_technician' }],
  ['a member of staff', { roleId: 'staff' }],
  ['an HR administrator', { roleId: 'hr_admin' }],
  ['a custom role', { roleId: 'practice_manager' }],
  ['a login with no role', { roleId: null }],
  ['a user with no roleId at all', {}],
  ['nobody (null)', null],
  ['nobody (undefined)', undefined],
]

describe('canSeeArchivedPatients', () => {
  it('is true for the Administrator, by roleId, and for nobody else', () => {
    expect(canSeeArchivedPatients(ADMIN)).toBe(true)
    for (const [who, user] of NOT_ADMINISTRATORS) {
      expect(canSeeArchivedPatients(user), who).toBe(false)
    }
  })

  it('reads roleId only: Better Auth’s own `role` column does not make anyone an Administrator', () => {
    expect(canSeeArchivedPatients({ roleId: 'receptionist', role: 'admin' } as never)).toBe(false)
    expect(canSeeArchivedPatients({ role: 'admin' } as never)).toBe(false)
  })

  it('is the same rule as `isAdminUser` in lib/rbac.ts, the single definition of "is an admin"', () => {
    // lib/rbac.ts cannot be imported here (it loads the auth stack, and 105 backend tests automock it),
    // so the rule is pinned where it is written: if `isAdminUser` ever changes, this fails and names this
    // module, which must follow it.
    const rbac = withoutComments(readFileSync(join(BACKEND_SRC, 'lib', 'rbac.ts'), 'utf8'))
    expect(rbac).toMatch(
      /export function isAdminUser\(u: \{ roleId\?: string \| null \} \| null \| undefined\): boolean \{\s*return u\?\.roleId === ROLES\.ADMIN\s*\}/
    )
  })
})

describe('visiblePatientsWhere — the rule for a query on `patients`', () => {
  it('is undefined for an Administrator: nothing is left out', () => {
    expect(visiblePatientsWhere(ADMIN)).toBeUndefined()
  })

  it('leaves archived patients out for everyone else, and for nobody (a missing user is not an administrator)', () => {
    for (const [who, user] of NOT_ADMINISTRATORS) {
      const condition = visiblePatientsWhere(user)
      expect(condition, who).toBeDefined()
      const { sql, params } = render(condition)
      expect(sql, who).toBe('"patients"."archived" = $1')
      expect(params, who).toEqual([false])
    }
  })
})

describe('patientVisibleSql — the rule for a child table keyed by a patient id', () => {
  it('is undefined for an Administrator', () => {
    expect(patientVisibleSql(appointments.patientId, ADMIN)).toBeUndefined()
  })

  it('is a NOT EXISTS on the patient row, correlated on the column it is given, with no parameter', () => {
    for (const [who, user] of NOT_ADMINISTRATORS) {
      const condition = patientVisibleSql(appointments.patientId, user)
      expect(condition, who).toBeDefined()
      const { sql, params } = render(condition)
      // A primary-key lookup of the patient's own `archived` flag: the child row is hidden when its
      // patient is archived, and shown when it has no patient at all (a NULL id matches nothing).
      expect(sql, who).toBe(
        'not exists (select 1 from "patients" archived_patient where archived_patient.id = "appointments"."patientId" and archived_patient.archived)'
      )
      expect(params, who).toEqual([])
    }
  })

  it('takes any column, so every child table asks it the same way', () => {
    const { sql } = render(patientVisibleSql(appointments.id, RECEPTIONIST))
    expect(sql).toContain('archived_patient.id = "appointments"."id"')
  })

  it('names its own alias for the patients row, so it can sit in a query that already reads `patients`', () => {
    // `where p.id = <outer patients.id>` would compare the inner row with itself: the inner table has its
    // own alias, and the column it is given keeps the outer table's name.
    const { sql } = render(patientVisibleSql(appointments.patientId, RECEPTIONIST))
    expect(sql).not.toMatch(/from "patients" where/)
    expect(sql).toMatch(/from "patients" archived_patient where archived_patient\.id = /)
  })
})

describe('activePatientsOnly — the condition that leaves archived patients out for EVERYONE', () => {
  it('is `patients.archived = false`, whoever is asking (it takes no user)', () => {
    expect(activePatientsOnly.length).toBe(0)
    const { sql, params } = render(activePatientsOnly())
    expect(sql).toBe('"patients"."archived" = $1')
    expect(params).toEqual([false])
  })
})

describe('normalizePatientId — every spelling Postgres reads as one uuid', () => {
  const CANONICAL = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'

  it('writes them all one way, so a text comparison is never what decides', () => {
    for (const spelled of [
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11',
      '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}',
      'a0eebc999c0b4ef8bb6d6bb9bd380a11',
      'a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11',
      '{a0eebc99-9c0b4ef8-bb6d6bb9-bd380a11}',
      '  a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11  ',
    ]) {
      expect(normalizePatientId(spelled), spelled).toBe(CANONICAL)
    }
  })

  it('is null for what Postgres would refuse, or for no id at all', () => {
    for (const text of [
      '',
      ' ',
      'search',
      'not-a-uuid',
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1', // one digit short
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a111', // one digit over
      'g0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', // not hex
      '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', // an unclosed brace
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}',
      'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11.json',
      'a0eebc99/9c0b/4ef8/bb6d/6bb9bd380a11',
      "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' or '1'='1",
    ]) {
      expect(normalizePatientId(text), JSON.stringify(text)).toBeNull()
    }
  })
})

describe('patientIdsInRequest — the patient a request names, in its path or its query', () => {
  const ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
  const OTHER = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
  const noQuery = () => undefined
  const query = (values: Record<string, string[]>) => (key: string) => values[key]

  it('finds the id in a path that names a patient', () => {
    expect(patientIdsInRequest(`/api/patients/${ID}`, noQuery)).toEqual([ID])
    expect(patientIdsInRequest(`/api/patients/${ID}/summary`, noQuery)).toEqual([ID])
    expect(patientIdsInRequest(`/api/payments/patient/${ID}/credit`, noQuery)).toEqual([ID])
    expect(patientIdsInRequest(`/api/patient-timeline/${ID}`, noQuery)).toEqual([ID])
    expect(patientIdsInRequest(`/api/ortho-consent/${ID}/delete`, noQuery)).toEqual([ID])
    // The patient is the first id in the path, whatever follows (a tag's id here).
    expect(patientIdsInRequest(`/api/patient-tags/patient/${ID}/${OTHER}`, noQuery)).toEqual([ID])
  })

  it('finds it in the query of a list door, under the key that door reads, in every spelling', () => {
    expect(
      patientIdsInRequest('/api/appointments', query({ patientId: [ID.toUpperCase()] }))
    ).toEqual([ID])
    expect(
      patientIdsInRequest('/api/documents/instances', query({ subjectId: [`{${ID}}`] }))
    ).toEqual([ID])
    // Every value of a repeated key is asked, not only the first one a route happens to read.
    expect(
      patientIdsInRequest('/api/appointments', query({ patientId: [OTHER, ID, OTHER] }))
    ).toEqual([OTHER, ID])
  })

  it('finds nothing where no patient is named: a patient-less list, a static segment, a key the door does not read', () => {
    for (const path of [
      '/api/patients',
      '/api/patients/search',
      '/api/patients/not-a-uuid',
      `/api/payments/${ID}`, // a payment's own id
      `/api/appointments/${ID}`, // a visit's
      '/api/appointments/upcoming-alerts',
      `/api/patient-cases/${ID}`, // a case's
      `/api/labs/cases/${ID}/notify-patient`,
      `/api/ledger-adjustments/patient/${ID}/plan`, // Administrator-only already
      `/api/payments/patient`, // no id
      `/api/payments/patients/${ID}`, // another word
    ]) {
      expect(patientIdsInRequest(path, query({ patientId: [ID] })), path).toEqual([])
    }
    expect(patientIdsInRequest('/api/appointments', query({ doctorId: [ID] }))).toEqual([])
    expect(patientIdsInRequest('/api/appointments', query({ patientId: ['not-a-uuid'] }))).toEqual(
      []
    )
    expect(patientIdsInRequest('/api/appointments', query({ patientId: [''] }))).toEqual([])
    // `subjectId` is read by the documents list only; `patientId` is not its key.
    expect(patientIdsInRequest('/api/documents/instances', query({ patientId: [ID] }))).toEqual([])
  })

  it('asks the query only for a path that has a patient key in it', () => {
    let asked = 0
    const counting = (key: string) => {
      asked++
      return key === 'patientId' ? [ID] : undefined
    }
    patientIdsInRequest('/api/payments', counting)
    patientIdsInRequest(`/api/patients/${ID}`, counting)
    expect(asked).toBe(0)
    patientIdsInRequest('/api/appointments', counting)
    expect(asked).toBeGreaterThan(0)
  })

  it('accepts a trailing slash, which the router would not match but which must not be a way round', () => {
    // Hono's router is strict by default (its own plain-text 404 for a trailing slash); the guard stays a
    // superset of it on purpose, because a guard that skipped trailing slashes would become a bypass the day
    // strict routing is turned off. The JSON 404 for an archived patient's id is the accepted difference.
    expect(patientIdsInRequest(`/api/patients/${ID}/`, noQuery)).toEqual([ID])
    expect(patientIdsInRequest('/api/appointments/', query({ patientId: [ID] }))).toEqual([ID])
  })

  // Review I-1. A door's tail used to be matched with `(?:/.*)?$`, and `.` does not match a line terminator,
  // so `/api/patient-tags/patient/<id>/<tag>%0A` (decoded: a real line feed at the end of the path, which Hono
  // still routes, the tag being a parameter) read no patient. The tail is `[\s\S]*` now. The characters are
  // built, not typed, so the test file holds no raw line separator.
  const TERMINATORS: Record<string, string> = {
    'a line feed': String.fromCharCode(0x0a),
    'a carriage return': String.fromCharCode(0x0d),
    'a line separator (U+2028)': String.fromCharCode(0x2028),
    'a paragraph separator (U+2029)': String.fromCharCode(0x2029),
    'a line feed and more text': `${String.fromCharCode(0x0a)}x`,
    'a line terminator in the middle of the tail': `${String.fromCharCode(0x0a)}x/y`,
  }

  it('finds the patient whatever line terminator ends, or sits in, the tail of a door of EVERY family that takes one', () => {
    for (const [how, end] of Object.entries(TERMINATORS)) {
      for (const path of [
        `/api/patient-tags/patient/${ID}/${OTHER}${end}`, // the door the review found: the tag is a parameter
        `/api/patients/${ID}/summary${end}`,
        `/api/patients/${ID}/${OTHER}${end}`,
        `/api/payments/patient/${ID}/credit${end}`,
        `/api/xrays/share-links/patient/${ID}/${OTHER}${end}`,
        `/api/patient-timeline/${ID}/${OTHER}${end}`,
        `/api/ortho-consent/${ID}/delete${end}`,
        `/api/access-management/patients/${ID}/sessions${end}`,
      ]) {
        expect(patientIdsInRequest(path, noQuery), `${how}: ${JSON.stringify(path)}`).toEqual([ID])
      }
    }
  })

  it('reads the id when a terminator comes straight after it (the id is trimmed), and not when more text follows it', () => {
    for (const end of [
      String.fromCharCode(0x0a),
      String.fromCharCode(0x0d),
      String.fromCharCode(0x2028),
      String.fromCharCode(0x2029),
    ]) {
      expect(patientIdsInRequest(`/api/patients/${ID}${end}`, noQuery)).toEqual([ID])
      expect(patientIdsInRequest(`/api/payments/patient/${ID}${end}`, noQuery)).toEqual([ID])
    }
    // Text after the terminator makes the segment no uuid, which Postgres refuses too: nothing is read, and
    // nothing could be (the route 500s on it).
    expect(
      patientIdsInRequest(`/api/patients/${ID}${String.fromCharCode(0x0a)}x`, noQuery)
    ).toEqual([])
  })

  it('reads a query value with a terminator at its ends as the id, the same way (the value is trimmed)', () => {
    for (const end of [
      String.fromCharCode(0x0a),
      String.fromCharCode(0x0d),
      String.fromCharCode(0x2028),
      String.fromCharCode(0x2029),
    ]) {
      expect(
        patientIdsInRequest('/api/appointments', query({ patientId: [`${ID}${end}`] }))
      ).toEqual([ID])
      expect(
        patientIdsInRequest('/api/documents/instances', query({ subjectId: [`${end}${ID}`] }))
      ).toEqual([ID])
    }
  })
})

describe('isGuardExempt — the paths the guard never looks at', () => {
  const ID = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'

  it('are the kiosk, the patient app and the Team app’s own routes, and nothing else', () => {
    for (const path of [
      '/api/kiosk',
      '/api/kiosk/xrays/patients',
      `/api/kiosk/consents/${ID}`,
      '/api/patient-portal/statement',
      `/api/patient-portal/${ID}`,
      '/api/patient-auth/select-profile',
      '/api/staff-portal/payslips',
    ]) {
      expect(isGuardExempt(path), path).toBe(true)
    }
  })

  it('are not the staff doors, nor a path that only starts with the same letters', () => {
    for (const path of [
      `/api/patients/${ID}`,
      `/api/payments/patient/${ID}`,
      '/api/appointments',
      '/api/kiosks',
      '/api/kiosk-reports/1',
      '/api/patient-portals',
      '/api/patient-authority',
      '/api/staff-portal-admin',
      '/api/xrays/patient/1',
    ]) {
      expect(isGuardExempt(path), path).toBe(false)
    }
  })

  // Review M-4. The list used to borrow the CSRF layer's public routes (`isCsrfBypassPath`), so a prefix
  // added there for an unrelated reason would have silently exempted any patient door under it. The list is
  // this module's own now: the public routes are not exempt by name (they name no patient in a door, so the
  // guard passes them on without a lookup, and a door put under one later would be guarded).
  it('do not borrow the CSRF layer’s public routes: they are not exempt', () => {
    for (const path of [
      '/api/xrays/public/share/some-token',
      '/api/appointment-workflow/public/confirm/some-token',
      '/api/website-bookings',
      '/api/website-bookings/anything',
      '/api/auth/sign-in/email',
      '/api/health',
      '/api/csrf',
      '/api/staff/attendance/webhook',
      '/api/internal/cron/anything',
    ]) {
      expect(isGuardExempt(path), path).toBe(false)
    }
  })
})

describe('what the module must not do', () => {
  const source = readFileSync(join(BACKEND_SRC, 'lib', 'patient-visibility.ts'), 'utf8')

  it('never imports lib/rbac: an automocked export there reads as "not an administrator", silently', () => {
    const imports = withoutComments(source).match(/from\s+['"][^'"]+['"]/g) ?? []
    expect(imports.length).toBeGreaterThan(0)
    for (const spec of imports) expect(spec, spec).not.toMatch(/rbac/)
    // ...and takes its roles from lib/modules, as routes/dashboard.ts does.
    expect(withoutComments(source)).toMatch(/import \{ ROLES \} from '\.\/modules'/)
  })

  it('borrows no public-route list from the CSRF layer: its exempt paths are its own (review M-4)', () => {
    const code = withoutComments(source)
    for (const spec of code.match(/from\s+['"][^'"]+['"]/g) ?? [])
      expect(spec, spec).not.toMatch(/csrf/)
    expect(code).not.toContain('isCsrfBypassPath')
  })
})

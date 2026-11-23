/**
 * P1-16 — one password rule wherever the app sets a password. See
 * project-docs/production-walkthrough-plan.md (Task 4.2).
 *
 * Before: POST /api/staff and setup-credentials checked for 10 characters, the three doctor routes
 * for 10, Better Auth's own reset and change endpoints for its length alone, and the API documents
 * promised 8 or 10. The rule is `checkPasswordPolicy` (@denel/utils, re-exported by
 * lib/password-policy.ts); Better Auth's endpoints get it from the `before` hook in auth.ts. This
 * test reads the source and fails, naming the file or the route, when
 *
 *   - a file writes a password (hashPassword / setUserPassword, or a library function that hashes
 *     for its caller) and never calls checkPasswordPolicy,
 *   - a route that writes a password does not check it itself, or
 *   - a rule of 8 or 10 characters is written into a route, the shared types or the API documents.
 */
import { readFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, sourceFiles } from './_source-scan'

/** Library code that writes a password its caller has already checked, and the functions it does it through. */
const DELEGATES: Record<string, { reason: string; writers: string[] }> = {
  'lib/password.ts': { reason: 'defines hashPassword itself', writers: [] },
  'lib/account-sessions.ts': {
    reason: 'setUserPassword hashes the password its callers checked',
    writers: ['setUserPassword'],
  },
  'lib/doctor-onboarding.ts': {
    reason: 'createDoctorLogin hashes the password the doctor routes checked',
    writers: ['createDoctorLogin', 'grantDoctorLogin'],
  },
}

/** Folders the rule does not reach, and why. */
const OUTSIDE: Record<string, string> = {
  'scripts/':
    'operator scripts and seeds; the seeded administrator is written directly, by design (P1-03 left out, 2026-10-29)',
}

const WRITERS = [
  'hashPassword',
  'setUserPassword',
  ...Object.values(DELEGATES).flatMap((d) => d.writers),
]
const WRITE = new RegExp(`(?<!function )\\b(?:${WRITERS.join('|')})\\(`)
const CHECK = /\bcheckPasswordPolicy\(/

const rel = (file: string) => relative(BACKEND_SRC, file).split(sep).join('/')
/** The code of a file, without whole-line comments (a comment may name what it explains). */
const codeOf = (text: string) =>
  codeLines(text)
    .map((l) => l.text)
    .join('\n')

/** Each route a file registers, with the code from its registration to the next one. */
function routesOf(code: string): Array<{ route: string; code: string }> {
  const starts = [
    ...code.matchAll(/^\w*[aA]pp\.(get|post|put|patch|delete|all)\(\s*(['"`])(.*?)\2/gm),
  ]
  return starts.map((m, i) => ({
    route: `${m[1].toUpperCase()} ${m[3]}`,
    code: code.slice(m.index ?? 0, starts[i + 1]?.index ?? code.length),
  }))
}

/** Code lines that state a password length of 8 or 10. */
function oldRules(text: string): Array<{ line: number; text: string }> {
  const rules = [
    /\.min\(\s*(?:8|10)\s*[,)]/,
    /\bmin\w*\s*[:=]\s*(?:8|10)\b/i,
    /\.length\s*[<>]=?\s*(?:8|10)\b/,
    /\b(?:8|10)\s*(?:characters|chars)\b/i,
    /\b(?:eight|ten)\s+characters\b/i,
  ]
  return codeLines(text)
    .filter((l) => /password/i.test(l.text) && rules.some((r) => r.test(l.text)))
    .map((l) => ({ line: l.line, text: l.text.trim() }))
}

const files = sourceFiles()
const inScope = files.filter(
  (file) =>
    !(rel(file) in DELEGATES) &&
    !Object.keys(OUTSIDE).some((folder) => rel(file).startsWith(folder))
)

describe('one password rule wherever the app sets a password (P1-16)', () => {
  it('the scan itself can see each kind of fault (so it cannot go blind)', () => {
    expect(WRITE.test('const hash = await hashPassword(body.password)')).toBe(true)
    expect(WRITE.test('await setUserPassword(db, id, newPassword)')).toBe(true)
    expect(WRITE.test('linkedUserId = await createDoctorLogin(tx, input)')).toBe(true)
    expect(WRITE.test('export async function hashPassword(password: string)')).toBe(false)
    expect(CHECK.test('const policy = checkPasswordPolicy(password, email)')).toBe(true)

    const two = routesOf(
      [
        "app.post('/a', async (c) => {",
        '  const policy = checkPasswordPolicy(body.password)',
        '  await hashPassword(body.password)',
        '})',
        'app.post(',
        "  '/b',",
        '  async (c) => {',
        '    await hashPassword(body.password)',
        '  }',
        ')',
      ].join('\n')
    )
    expect(two.map((r) => r.route)).toEqual(['POST /a', 'POST /b'])
    expect(CHECK.test(two[0].code)).toBe(true)
    expect(CHECK.test(two[1].code)).toBe(false)

    for (const bad of [
      "  defaultPassword: z.string().min(10, 'Password must be at least 10 characters'),",
      "                  password: { type: 'string', minLength: 8 },",
      '    if (typeof body.password !== "string" || body.password.length < 10) {',
      "            'Missing name, password under 10 characters, …',",
      'const MIN_PASSWORD_LENGTH = 10',
    ]) {
      expect(oldRules(bad), bad).toHaveLength(1)
    }
    expect(
      oldRules("  phone: z.string().min(10, 'Phone must be at least 10 characters'),")
    ).toEqual([])
    expect(oldRules('// staff-core required 10 characters for a password')).toEqual([])
  })

  it('reads the whole backend source', () => {
    expect(files.length).toBeGreaterThan(200)
    for (const [file, why] of Object.entries(DELEGATES)) {
      expect(
        files.some((f) => rel(f) === file),
        file
      ).toBe(true)
      expect(why.reason.length, file).toBeGreaterThan(10)
    }
    for (const [folder, why] of Object.entries(OUTSIDE))
      expect(why.length, folder).toBeGreaterThan(10)
  })

  it('finds the routes it checks, and each route that writes a password among them', () => {
    // If a file stopped registering routes the way routesOf reads them, the per-route check below
    // would pass on nothing. These are the routes that set a password today.
    const WRITERS: Record<string, string[]> = {
      'routes/staff-core.ts': [
        'POST /',
        'POST /:id{[0-9a-fA-F-]{36}}/reset-password',
        'POST /:id{[0-9a-fA-F-]{36}}/setup-credentials',
      ],
      'routes/specialists.ts': ['POST /', 'POST /onboard', 'POST /:id/grant-login'],
      'routes/staff-portal.ts': ['POST /forgot-password/reset'],
      'routes/staff-registration.ts': ['POST /invites/:id/approve'],
      'routes/users.ts': ['PATCH /:id', 'POST /'],
    }
    for (const [file, writers] of Object.entries(WRITERS)) {
      const routes = routesOf(codeOf(readFileSync(resolve(BACKEND_SRC, file), 'utf8')))
      expect(routes.length, file).toBeGreaterThan(writers.length)
      for (const route of writers) {
        const found = routes.find((r) => r.route === route)
        expect(found, `${file}  ${route}`).toBeDefined()
        expect(WRITE.test(found?.code ?? ''), `${file}  ${route} writes a password`).toBe(true)
      }
    }
  })

  it('every file that calls hashPassword( or setUserPassword( also calls checkPasswordPolicy(', () => {
    const missing = inScope
      .filter((file) => {
        const code = codeOf(readFileSync(file, 'utf8'))
        return WRITE.test(code) && !CHECK.test(code)
      })
      .map(rel)
    expect(
      missing,
      `these write a password without checkPasswordPolicy():\n${missing.join('\n')}`
    ).toEqual([])
  })

  it('every route that writes a password checks it itself', () => {
    const missing = inScope
      .filter((file) => rel(file).startsWith('routes/'))
      .flatMap((file) =>
        routesOf(codeOf(readFileSync(file, 'utf8')))
          .filter((r) => WRITE.test(r.code) && !CHECK.test(r.code))
          .map((r) => `${rel(file)}  ${r.route}`)
      )
    expect(
      missing,
      `these routes write a password without checkPasswordPolicy():\n${missing.join('\n')}`
    ).toEqual([])
  })

  it('no password rule of 8 or 10 remains in routes, types or the API documents', () => {
    const typesSrc = resolve(BACKEND_SRC, '../../packages/types/src')
    const scanned = [
      ...files.filter((f) => rel(f).startsWith('routes/') || rel(f) === 'lib/openapi-spec.ts'),
      ...sourceFiles(typesSrc),
    ]
    expect(scanned.some((f) => f.startsWith(typesSrc))).toBe(true)
    const found = scanned.flatMap((file) =>
      oldRules(readFileSync(file, 'utf8')).map(
        (hit) =>
          `${relative(resolve(BACKEND_SRC, '../..'), file).split(sep).join('/')}:${hit.line}  ${hit.text}`
      )
    )
    expect(found, `state the shared rule instead:\n${found.join('\n')}`).toEqual([])
  })
})

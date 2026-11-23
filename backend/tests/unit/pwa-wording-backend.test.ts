/**
 * The word "PWA" does not reach a screen from the backend (batch B2, A4-5 / 6-5).
 *
 * The clinic's staff and patients know the Team app and the patient app; "PWA" is what the code
 * calls them. The portals' own wording guard (portals/tests/unit/pwa-wording-guard.test.ts) reads
 * the screens' source, so it cannot see the words the backend serves as DATA: the seeded bundle
 * names the Access screens print, the CRM funnel's stage names, the lifecycle checklist an HR
 * administrator reads, the descriptions in the settings registry.
 *
 * Wire-protocol identifiers stay (`X-App-Id: pwa`, the scope key `pwa`, `bundle_pwa_*` ids, file
 * names): they are not read by a person, and renaming them would break every signed-in browser.
 * That is why the data check is on NAMES and DESCRIPTIONS, and the source check is on quoted words
 * written in capitals — an identifier is lower-case.
 */
import { join, relative, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { SYSTEM_BUNDLES } from '../../src/config/bundles.config'
import { SYSTEM_ROLES } from '../../src/config/roles.config'
import { LIFECYCLE_TEMPLATES } from '../../src/lib/lifecycle-tasks'
import { quotedStrings } from './_quoted-strings'
import { BACKEND_SRC } from './_source-scan'

const PWA = /\bPWA\b/i

describe('the seeded bundles', () => {
  it('there are some to check (this cannot go blind)', () => {
    expect(SYSTEM_BUNDLES.length).toBeGreaterThan(20)
    expect(SYSTEM_BUNDLES.some((b) => b.scope === 'pwa')).toBe(true)
  })

  it.each(
    SYSTEM_BUNDLES.map((b) => [b.id, b.name, b.description])
  )('%s: no PWA in its name or description', (_id, name, description) => {
    expect(name).not.toMatch(PWA)
    expect(description ?? '').not.toMatch(PWA)
  })

  it('the three Team-app bundles are named for the Team app, and keep their ids', () => {
    const named = Object.fromEntries(SYSTEM_BUNDLES.map((b) => [b.id, b.name]))

    // seed-rbac finds a bundle by id and rewrites its name on every run (scripts/seed-rbac.ts), so
    // an existing database is renamed by the next deploy; the id is the key and does not change.
    expect(named.bundle_pwa_standard).toBe('Team app - Standard Access')
    expect(named.bundle_pwa_training_only).toBe('Team app - Training Only')
    expect(named.bundle_pwa_lab_technician).toBe('Team app - Lab Technician')
  })

  it('every bundle still has its id, scope and permissions', () => {
    for (const id of [
      'bundle_pwa_standard',
      'bundle_pwa_training_only',
      'bundle_pwa_lab_technician',
    ]) {
      const bundle = SYSTEM_BUNDLES.find((b) => b.id === id)
      expect(bundle, id).toBeDefined()
      expect(bundle?.scope, id).toBe('pwa')
      expect(bundle?.permissions.length, id).toBeGreaterThan(0)
    }
  })
})

// Phase 2: the built-in roles' descriptions are printed by Access Management and seeded by
// seed-rbac, which rewrites a built-in role's name and description on every run, so an existing
// database takes the new words at the next deploy.
describe('the built-in roles', () => {
  it('there are some to check (this cannot go blind)', () => {
    expect(SYSTEM_ROLES.length).toBeGreaterThanOrEqual(6)
    expect(SYSTEM_ROLES.some((r) => r.scopes.includes('pwa'))).toBe(true)
  })

  it.each(
    SYSTEM_ROLES.map((r) => [r.id, r.name, r.description])
  )('%s: no PWA in its name or description', (_id, name, description) => {
    expect(name).not.toMatch(PWA)
    expect(description).not.toMatch(PWA)
  })

  it('the Staff role is described by the Team app, and keeps its id and scope', () => {
    const staff = SYSTEM_ROLES.find((r) => r.id === 'staff')

    expect(staff?.description).toContain('Team-app-only self-service')
    expect(staff?.scopes).toEqual(['pwa'])
  })
})

describe('the staff lifecycle checklist an HR administrator reads', () => {
  const tasks = Object.values(LIFECYCLE_TEMPLATES).flat()

  it.each(
    tasks.map((t) => [t.key, t.label, t.description])
  )('%s: no PWA in its label or description', (_key, label, description) => {
    expect(label).not.toMatch(PWA)
    expect(description ?? '').not.toMatch(PWA)
  })

  it('the onboarding task for the staff app is the Team app, the offboarding one names it too', () => {
    const setup = LIFECYCLE_TEMPLATES.onboarding.find((t) => t.key === 'pwa_account_setup')
    const revoked = LIFECYCLE_TEMPLATES.offboarding.find((t) => t.key === 'access_revoked')

    // The key is stored on every checklist row already made: it stays. The words are the new hire's.
    expect(setup?.label).toBe('Team app account set up')
    expect(revoked?.description).toContain('Portal, Team app, and Access Management')
  })
})

// ── The backend's own source ────────────────────────────────────────────────
// (`quotedStrings`, in ./_quoted-strings, reads every string a file's CODE holds with the TypeScript
// parser: comments are not nodes, so they are never read.)

/**
 * The files whose strings a person reads and that this batch renamed. A file is added here when its
 * words are changed; an uppercase PWA anywhere in a quoted string of these fails.
 */
const FILES = [
  'config/bundles.config.ts',
  'config/roles.config.ts',
  'routes/access-management.ts',
  'routes/analytics-crm.ts',
  'lib/lifecycle-tasks.ts',
  'lib/settings-registry.ts',
]

describe('the strings of the files this batch renamed', () => {
  it('the scanner reads strings and ignores comments (so it cannot go blind or cry wolf)', () => {
    const sample = join(BACKEND_SRC, 'lib', 'lifecycle-tasks.ts')
    expect(quotedStrings(sample).length).toBeGreaterThan(10)

    // A comment, a string, and a template with a substitution, written without a backslash or a
    // curly-in-a-string so that nothing here is itself a lint finding.
    const tick = String.fromCharCode(96)
    const dollar = String.fromCharCode(36)
    const probe = ts.createSourceFile(
      'probe.ts',
      [
        '// a PWA in a comment',
        "const a = 'a PWA in a string'",
        'const b = ' + tick + 'a PWA in a ' + dollar + '{1} template' + tick,
        '/* PWA */',
      ].join(String.fromCharCode(10)),
      ts.ScriptTarget.Latest,
      true
    )
    const found: string[] = []
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateTail(node))
        found.push(node.text)
      ts.forEachChild(node, visit)
    }
    visit(probe)
    expect(found).toEqual(['a PWA in a string', 'a PWA in a ', ' template'])
  })

  it.each(FILES)('%s: no quoted string says PWA', (path) => {
    const file = join(BACKEND_SRC, ...path.split('/'))
    const offenders = quotedStrings(file)
      .filter((s) => /\bPWA\b/.test(s.text))
      .map((s) => `${relative(BACKEND_SRC, file).split(sep).join('/')}:${s.line}  ${s.text}`)

    expect(offenders).toEqual([])
  })
})

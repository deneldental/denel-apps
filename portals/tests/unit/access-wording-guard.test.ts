/**
 * Guard: the access screens of the portal and the HR app name an app by its name and a login that
 * cannot sign in as "deactivated" (fix batch F2a, UX-10 and UX-21).
 *
 * UX-10: the "PWA to Team app" sweep missed the Roles and Bundles tables, which printed the key —
 * "Pwa", "PWA", "hr" — beside a select that said "Team app". Every badge, check box and select now
 * takes its name from `appScopeLabel` in `@denel/rbac`. This reads the screens' source (comments taken
 * out by the real scanner, `_source-scan.ts`) and fails when a screen prints a key between tags again.
 *
 * UX-21: "suspended", "banned" and "bans" are how the code stores a closed login, not what anyone
 * reads: "Deactivated" is a person who cannot sign in until they are reactivated, "Offboarded" one who
 * has left. The words are looked for in text a person reads — not in identifiers (`user.banned`), in
 * properties, or in quoted API values (`'suspended'`).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withoutComments } from './_source-scan'

/** Repo root, from `portals/tests/unit`. */
const ROOT = resolve(__dirname, '../../..')

/** The access screens of both apps: roles, bundles, the matrix, the Access tabs, the specialist sheets. */
const ACCESS_DIRS = [
  'portals/src/features/users',
  'portals/src/features/access-management',
  'portals/src/features/specialists',
  'portals/src/features/staff',
  'hr/src/features/access-management',
  'hr/src/features/staff',
]

/** Every `.ts` / `.tsx` file under `dir`, as a repo-relative path with forward slashes. */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') sourceFiles(full, out)
    } else if (/\.tsx?$/.test(entry.name)) {
      out.push(
        full
          .slice(ROOT.length + 1)
          .split(sep)
          .join('/')
      )
    }
  }
  return out
}

const read = (file: string) => withoutComments(readFileSync(join(ROOT, file), 'utf8'))

/** A variable (`scope`, `s`, `b.scope`, `row?.scope`) printed as the only child of an element. */
const RAW_KEY_BETWEEN_TAGS = />\s*\{\s*(?:[A-Za-z_$][\w$]*\??\.)*(?:scope|s|sc)\s*\}\s*</

/** A closed-login word in text a person reads: not part of an identifier or property, not a quoted value. */
const CLOSED_LOGIN_WORD = /(?<![\w$.'"`])(?:suspend\w*|banned|bans?)\b/gi

/** The same word at the start of a sentence in quotes (`'Banned user'`): capitalised, unlike an API value (`'suspended'`). */
const CLOSED_LOGIN_WORD_IN_QUOTES = /(?<=['"`])(?:Suspend\w*|Banned|Bans?)\b/g

const closedLoginWords = (code: string): string[] => [
  ...(code.match(CLOSED_LOGIN_WORD) ?? []),
  ...(code.match(CLOSED_LOGIN_WORD_IN_QUOTES) ?? []),
]

describe('the scans can see what they look for', () => {
  it('a key between tags is found; a label, an attribute and a call are not', () => {
    for (const printed of [
      '<Badge>{scope}</Badge>',
      '<Badge key={s} variant="outline">\n  {s}\n</Badge>',
      '<TagBadge label={b.scope}>{b.scope}</TagBadge>',
      '<span className="text-sm capitalize">{scope}</span>',
      '<td>{role?.scope}</td>',
    ]) {
      expect(RAW_KEY_BETWEEN_TAGS.test(printed), printed).toBe(true)
    }
    for (const fine of [
      '<Badge>{appScopeLabel(scope)}</Badge>',
      '<Item key={s} value={s}>{label}</Item>',
      '<Checkbox checked={scopes.has(s)} />',
      '<Row scope={scope} />',
    ]) {
      expect(RAW_KEY_BETWEEN_TAGS.test(fine), fine).toBe(false)
    }
  })

  it('"suspended" in a sentence is found; an identifier, a property and an API value are not', () => {
    const found = closedLoginWords
    expect(found('<p>Their login is suspended, so they cannot sign in.</p>')).toHaveLength(1)
    expect(found("toast.success('Banned user')")).toHaveLength(1)
    expect(found('<Badge>Banned</Badge>')).toHaveLength(1)
    expect(found('<p>The account bans nobody.</p>')).toHaveLength(1)
    expect(found('setBanned(res.data.user.banned)')).toHaveLength(0)
    expect(found("login?.state === 'suspended'")).toHaveLength(0)
    expect(found('LOGIN_SUSPENSION_SENTENCES.other')).toHaveLength(0)
    expect(found('const suspension = permissions?.user.suspension')).toHaveLength(0)
  })

  it('looks at both apps’ access screens', () => {
    const files = ACCESS_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
    expect(files.some((f) => f.startsWith('portals/src/features/users/'))).toBe(true)
    expect(files.some((f) => f.startsWith('hr/src/features/access-management/'))).toBe(true)
    expect(files).toContain('portals/src/features/users/components/roles-section.tsx')
    expect(files).toContain('hr/src/features/access-management/pages/bundles.tsx')
    expect(files).toContain('hr/src/features/staff/components/edit-access-sheet.tsx')
  })
})

describe('no access screen prints an app key (UX-10)', () => {
  it('none of them puts a raw scope between tags', () => {
    const offenders = ACCESS_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir))).filter((file) =>
      RAW_KEY_BETWEEN_TAGS.test(read(file))
    )
    expect(offenders, 'Say appScopeLabel(scope) — "Team app", not "pwa".').toEqual([])
  })

  it('the screens that list apps take their names from @denel/rbac', () => {
    const NAMED: ReadonlyArray<[string, RegExp]> = [
      ['portals/src/features/users/components/roles-section.tsx', /APP_SCOPE_OPTIONS\.map\(/],
      ['portals/src/features/users/components/roles-section.tsx', /appScopeLabel\(/],
      ['portals/src/features/users/components/bundles-section.tsx', /BUNDLE_SCOPE_OPTIONS\.map\(/],
      ['portals/src/features/users/components/bundles-section.tsx', /appScopeLabel\(/],
      ['hr/src/features/access-management/pages/roles.tsx', /APP_SCOPE_OPTIONS\.map\(/],
      ['hr/src/features/access-management/pages/roles.tsx', /appScopeLabel\(/],
      ['hr/src/features/access-management/pages/bundles.tsx', /BUNDLE_SCOPE_OPTIONS\.map\(/],
      ['hr/src/features/access-management/pages/bundles.tsx', /appScopeLabel\(/],
      ['hr/src/features/staff/components/edit-access-sheet.tsx', /appScopeLabel\(/],
    ]
    for (const [file, pattern] of NAMED) {
      expect(read(file), `${file} uses ${pattern}`).toMatch(pattern)
    }
  })

  it('no screen speaks of "scopes", "interface scopes" or "slug-locked" to a person', () => {
    for (const file of [
      'portals/src/features/users/components/roles-section.tsx',
      'portals/src/features/users/components/bundles-section.tsx',
      'hr/src/features/access-management/pages/roles.tsx',
      'hr/src/features/access-management/pages/bundles.tsx',
      'hr/src/features/access-management/pages/index.tsx',
      'hr/src/features/staff/components/edit-access-sheet.tsx',
    ]) {
      // The phrases the screens used (a variable named `scopes` is code and stays).
      expect(
        read(file).match(
          /Interface scopes|interface scopes|slug-locked|no scopes|Application Access|Scopes (?:added|removed)|<TableHead>Scopes?<|<Label>Scope<|Scopes \+|scopes &/g
        ) ?? [],
        file
      ).toEqual([])
    }
  })
})

describe('one vocabulary: deactivated, offboarded — not suspended or banned (UX-21)', () => {
  it.each([
    'portals/src/features/staff/components/permissions-tab.tsx',
    'portals/src/features/specialists/components/specialist-status-button.tsx',
    'portals/src/features/specialists/components/specialist-access-step.tsx',
    'portals/src/features/access-management/pages/index.tsx',
    'hr/src/features/staff/components/permissions-tab.tsx',
    'hr/src/features/staff/role-access.ts',
    'hr/src/features/staff/components/edit-access-sheet.tsx',
    'hr/src/features/access-management/pages/index.tsx',
  ])('%s never says suspended, banned or bans in text a person reads', (file) => {
    expect(closedLoginWords(read(file))).toEqual([])
  })

  it('the portal’s Who-can-do lookup marks a closed login "Deactivated"', () => {
    expect(read('portals/src/features/access-management/pages/index.tsx')).toContain('Deactivated')
  })
})

/**
 * One name per role (walk problem P1-22).
 *
 * The Staff list showed Dan's role as "Hr Admin" (the stored id, prettified by hand) while the
 * Add Staff picker and the role's own description said "HR Administrator", and the Add Staff and
 * Edit access pickers called the Administrator "Admin". Every screen now asks `roleLabel` in
 * `@denel/rbac`, which reads one list of names (`ROLE_NAMES`, kept equal to the server's role
 * config by backend/tests/unit/rbac-config.test.ts).
 *
 * The last test keeps the habit from coming back: it reads the HR and portal sources and fails,
 * naming the file and line, when a screen turns a role into words by hand again.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SPECIALIST_ONLY_ROLES, TEAM_ROLE_OPTIONS } from '@/features/staff/__mock__/team-members'
import { WIZARD_ROLES } from '@/features/staff/role-access'
import { ROLE_NAMES, roleLabel } from '@/lib/modules'
import { ROLE_OPTIONS } from '@/lib/roles'

describe('roleLabel', () => {
  it('names hr_admin "HR Administrator", never "Hr Admin"', () => {
    expect(roleLabel('hr_admin')).toBe('HR Administrator')
  })

  it('names every built-in role as the server does', () => {
    expect(roleLabel('admin')).toBe('Administrator')
    expect(roleLabel('doctor')).toBe('Doctor')
    expect(roleLabel('receptionist')).toBe('Receptionist')
    expect(roleLabel('external_trainer')).toBe('External Trainer')
    expect(roleLabel('lab_technician')).toBe('Lab Technician')
    expect(roleLabel('staff')).toBe('Staff')
  })

  it('shows a custom role by its own stored name', () => {
    expect(roleLabel('3f2c9a1e-7b4d-4c1a-9e0f-1a2b3c4d5e6f', 'Senior Assistant')).toBe(
      'Senior Assistant'
    )
    // As typed: the stored name is the clinic's wording, not ours to re-case.
    expect(roleLabel('custom-1', 'night shift lead')).toBe('night shift lead')
  })

  it('shows a custom role with no stored name by its id in Title Case', () => {
    expect(roleLabel('senior_assistant')).toBe('Senior Assistant')
    expect(roleLabel('night-shift-lead')).toBe('Night Shift Lead')
    expect(roleLabel('senior_assistant', '   ')).toBe('Senior Assistant')
    expect(roleLabel('senior_assistant', null)).toBe('Senior Assistant')
  })

  it('gives a built-in role its one name even when a stored name says otherwise', () => {
    expect(roleLabel('admin', 'Admin')).toBe('Administrator')
    expect(roleLabel('hr_admin', 'Hr Admin')).toBe('HR Administrator')
  })

  it('says "No role" when there is none', () => {
    expect(roleLabel(null)).toBe('No role')
    expect(roleLabel(undefined)).toBe('No role')
    expect(roleLabel('')).toBe('No role')
    expect(roleLabel('  ')).toBe('No role')
  })

  it('does not mistake a property every object has for a built-in role', () => {
    expect(roleLabel('constructor')).toBe('Constructor')
  })
})

describe('the HR label tables read the shared names', () => {
  it('Add Staff and Edit access call the Administrator by its own name', () => {
    expect(TEAM_ROLE_OPTIONS.find((o) => o.value === 'admin')?.label).toBe('Administrator')
    expect(WIZARD_ROLES.find((o) => o.value === 'admin')?.label).toBe('Administrator')
  })

  it.each([
    ['Edit access / registration picker', TEAM_ROLE_OPTIONS],
    ['Add Staff wizard', WIZARD_ROLES],
    ['Memos audience picker', ROLE_OPTIONS],
  ] as const)('%s uses a name from ROLE_NAMES for every role it offers', (_where, options) => {
    for (const option of options) {
      expect(option.label, option.value).toBe(ROLE_NAMES[option.value])
    }
  })

  it('the Memos audience picker can offer the HR Administrator', () => {
    expect(ROLE_OPTIONS.find((o) => o.value === 'hr_admin')?.label).toBe('HR Administrator')
  })

  it('a doctor opened on Edit access is named as the server names it', () => {
    expect(SPECIALIST_ONLY_ROLES.doctor).toBe(ROLE_NAMES.doctor)
  })
})

// ── No screen turns a role into words by hand ────────────────────────────────

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE_ROOTS = [
  { app: 'hr', dir: resolve(HERE, '../../src') },
  { app: 'portals', dir: resolve(HERE, '../../../portals/src') },
]

/** Files that match on purpose, and why. */
const ALLOWED: Record<string, string> = {
  'portals/src/features/documents/components/subject-documents.tsx':
    'the role of a person signing a document (patient, witness), not a system role',
}

type Hit = { line: number; what: string; text: string }

/** `.replace(/_/g, ' ')` and `.replaceAll('_', ' ')`. */
const UNDERSCORE_TO_SPACE = /\.replace(?:All)?\(\s*(?:\/_\/g|['"]_['"])\s*,\s*['"] ['"]\s*\)/
/** `.split(/[_\-\s]+/)`, how the old formatRoleLabel cut an id into words. */
const SPLIT_ON_UNDERSCORE = /\.split\(\s*\/\[_\\-\\s\]\+\/\s*\)/
/** A local formatter such as `formatRoleLabel`. */
const LOCAL_FORMATTER =
  /\b(?:function|const|let)\s+(?:format|pretty|prettify|humani[sz]e)\w*Role\w*/i
/** The Tailwind class (or a bare prop) that upper-cases the first letter of each word. */
const CAPITALIZE = /(?:^|["'`\s])capitalize(?:$|["'`\s])/

/** The lines of `text` that are code, with their 1-based numbers (whole-line comments left out). */
function codeLines(text: string): Array<{ line: number; text: string }> {
  let inBlock = false
  const out: Array<{ line: number; text: string }> = []
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim()
    if (inBlock) {
      if (t.includes('*/')) inBlock = false
      return
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true
      return
    }
    if (t.startsWith('//')) return
    out.push({ line: i + 1, text: raw })
  })
  return out
}

/** From a line to the end of the element it opens: at most three lines, cut at the first closing tag. */
function elementFrom(lines: Array<{ text: string }>, i: number): string {
  const chunk = lines
    .slice(i, i + 3)
    .map((l) => l.text)
    .join('\n')
  const close = chunk.indexOf('</')
  return close === -1 ? chunk : chunk.slice(0, close)
}

function findHandFormattedRoles(text: string): Hit[] {
  const lines = codeLines(text)
  const hits: Hit[] = []
  lines.forEach(({ line, text: code }, i) => {
    const hit = (what: string) => hits.push({ line, what, text: code.trim() })
    // `r.id.replace(...)` is how a role picker once spelled out the id of its option.
    if (UNDERSCORE_TO_SPACE.test(code) && (/role/i.test(code) || /\bid\.replace\(/.test(code)))
      hit('turns a role id into words with replace()')
    if (SPLIT_ON_UNDERSCORE.test(code)) hit('cuts an id into words by hand')
    if (LOCAL_FORMATTER.test(code)) hit('defines its own role formatter')
    if (CAPITALIZE.test(code) && /\{[^{}]*role[^{}]*\}/i.test(elementFrom(lines, i)))
      hit('leaves a role to the CSS "capitalize" class')
  })
  return hits
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.tsx?$/.test(name)) out.push(full)
  }
  return out
}

describe('no file in hr/src or portals/src formats a role by hand', () => {
  it('the scan itself can see each kind of fault (so it cannot go blind)', () => {
    const bad = [
      "<TagBadge label={m.role}>{m.role.replace(/_/g, ' ')}</TagBadge>",
      "value={String(staff.role).replace(/_/g, ' ')}",
      "label: r.name || r.id.replace(/_/g, ' '),",
      '  .split(/[_\\-\\s]+/)',
      'function formatRoleLabel(raw: string | null | undefined): string {',
      '<TagBadge className="text-[10px] capitalize">{row.original.role}</TagBadge>',
      '<Badge variant="secondary" className="capitalize text-xs">\n  {s.role}\n</Badge>',
      '<p className="mt-1 capitalize">\n  {data?.staff?.role || ""} · {data?.staff?.staffType}\n</p>',
    ]
    for (const source of bad) expect(findHandFormattedRoles(source), source).not.toHaveLength(0)

    const fine = [
      '<TagBadge label={m.role}>{roleLabel(m.role)}</TagBadge>',
      "{module.replace(/_/g, ' ')}",
      '<span className="font-semibold capitalize">{r.name}</span>',
      '<Badge key={scope} variant="outline" className="text-xs capitalize">\n  {scope}\n</Badge>',
      '<Field label="System role" value={roleLabel(staff.role)} />',
      '// "external_trainer" → "External Trainer", what role.replace(/_/g, \' \') used to do',
      "/**\n * role.replace(/_/g, ' ') is what this replaced\n */",
    ]
    for (const source of fine) expect(findHandFormattedRoles(source), source).toHaveLength(0)
  })

  it('no screen turns a role into words itself — they all ask roleLabel', () => {
    const found: string[] = []
    for (const { app, dir } of SOURCE_ROOTS) {
      for (const file of sourceFiles(dir)) {
        const name = `${app}/src/${relative(dir, file).split(sep).join('/')}`
        if (ALLOWED[name]) continue
        for (const hit of findHandFormattedRoles(readFileSync(file, 'utf8'))) {
          found.push(`${name}:${hit.line}  ${hit.what}  ${hit.text}`)
        }
      }
    }
    expect(found).toEqual([])
  })
})

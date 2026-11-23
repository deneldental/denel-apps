/**
 * "PWA" is not a word a person reads, anywhere the backend or the shared packages write one
 * (T1 / 6-5).
 *
 * The portals' guard (portals/tests/unit/pwa-wording-guard.test.ts) reads the screens' source, and
 * `pwa-wording-backend.test.ts` checks the seeded names and the strings of the files batch B2
 * renamed. Neither can see a string in a file nobody listed: audit 6 found the seeded bundles
 * `PWA Standard Access` on screen while the guard was green. So this reads EVERY string of the
 * backend's source (config, routes, lib, the app itself) and of every shared package's source
 * (`packages/*\/src`: the wording of roles, modules and apps, and the shared screens' text), with
 * the TypeScript parser, so a comment is never read and a string spread over lines or holding `//`
 * cannot hide one.
 *
 * What is allowed is spelled below, form by form, because each is the wire protocol or a developer's
 * page, not a sentence for a clinic's staff:
 *  - the scope key `pwa` where the keys are LISTED (`portal | pwa | hr`: the answer of an API that
 *    names the values it accepts),
 *  - a name that carries it with a hyphen, underscore, dot or slash (`staff-pwa.*` cookie,
 *    `revoke-pwa`, `bundle_pwa_standard`, `/pwa/`),
 *  - the word inside `scripts/` (operator tools that print to a terminal, never a screen),
 *  - the one sentence of the API document below, named with its reason.
 * Anything else, upper case first, fails and names the file, the line and the string.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { quotedStrings } from './_quoted-strings'
import { BACKEND_SRC } from './_source-scan'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const PACKAGES = join(ROOT, 'packages')

/** Folders no screen reads: operator tools that print to a terminal. */
const NOT_A_SCREEN = ['scripts/']

/**
 * Strings that name a thing with the word, with the reason. Each is matched whole, so a second
 * occurrence (a new one) is a new finding. Written as `file: text`.
 */
const ALLOWED_STRINGS: Record<string, string> = {}

/**
 * The scope keys written as a list of keys and nothing else: `portal | pwa | hr`, `portal, pwa or
 * hr`, `app: portal | hr | reports | patient | pwa | null`.
 */
const SCOPE_KEY_LIST =
  /\b(?:portal|hr|reports|patient|pwa|null)(?:(?:\s*[|,]\s*(?:or\s+)?|\s+or\s+)(?:portal|hr|reports|patient|pwa|null)\b)+/g
/** A name that carries the key: `staff-pwa.*`, `revoke-pwa`, `bundle_pwa_standard`, `pwa_`, `/pwa/`, `.pwa`. */
const WIRE_NAME = /[-_./]pwa|pwa[-_./]/i
const THE_WORD = /\bpwa\b/i

/** True when a string says "PWA" in words a person would read. */
function saysPwa(text: string): boolean {
  // An embedded image (a base64 data URL) holds capitals by chance; it is not words.
  if (text.startsWith('data:')) return false
  if (/\bPWA\b/.test(text)) return true
  // One word with no space is an identifier, not a sentence: the key itself ('pwa'), a column, a
  // cookie or an id. Spelled with a capital it would be a label, which is not allowed.
  if (!text.trim().includes(' ')) {
    return text.toLowerCase().includes('pwa') && !text.includes('pwa')
  }
  // Lower case is the wire key, which is allowed in the forms above and nowhere else.
  const rest = text.replace(SCOPE_KEY_LIST, ' ').replace(WIRE_NAME, ' ')
  return THE_WORD.test(rest)
}

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) files(full, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith('.d.ts'))
      out.push(full)
  }
  return out
}

const packageSources = readdirSync(PACKAGES)
  .map((name) => join(PACKAGES, name, 'src'))
  .filter((dir) => {
    try {
      return statSync(dir).isDirectory()
    } catch {
      return false
    }
  })

const SCANNED = [
  ...files(BACKEND_SRC).map((file) => ({ file, label: relative(BACKEND_SRC, file) })),
  ...packageSources.flatMap((dir) =>
    files(dir).map((file) => ({ file, label: relative(ROOT, file) }))
  ),
].map((s) => ({ ...s, label: s.label.split(sep).join('/') }))

describe('the scan can see what it is for (so it cannot go blind)', () => {
  it('reads the backend source and every shared package that has some', () => {
    const labels = SCANNED.map((s) => s.label)

    expect(SCANNED.length).toBeGreaterThan(250)
    expect(labels).toContain('config/bundles.config.ts')
    expect(labels).toContain('config/roles.config.ts')
    expect(labels.some((l) => l.startsWith('routes/'))).toBe(true)
    expect(labels.some((l) => l.startsWith('lib/'))).toBe(true)
    for (const pkg of ['rbac', 'utils', 'ui', 'types']) {
      expect(
        labels.some((l) => l.startsWith(`packages/${pkg}/src/`)),
        pkg
      ).toBe(true)
    }
  })

  it('reads the strings of a file, and the text between the tags of a .tsx file', () => {
    expect(quotedStrings(join(BACKEND_SRC, 'config', 'bundles.config.ts')).length).toBeGreaterThan(
      50
    )
    const tsx = SCANNED.find((s) => s.file.endsWith('.tsx'))
    expect(tsx, 'a .tsx file in the packages').toBeDefined()
    expect(quotedStrings((tsx as { file: string }).file).length).toBeGreaterThan(0)
  })

  it('says PWA of a sentence, and of a bundle name restored to the old one', () => {
    for (const bad of [
      'PWA Standard Access',
      'PWA Training Only',
      'Failed to list patient PWA access',
      'Patient PWA login',
      'the pwa app',
      'Pwa access',
      'Your PWA is ready',
    ]) {
      expect(saysPwa(bad), bad).toBe(true)
    }
  })

  it('lets the wire key through where it is a key, and nowhere else', () => {
    for (const fine of [
      'scope must be portal, pwa or hr',
      'Missing or invalid scope. Use: portal | pwa | hr',
      '{ app: portal | hr | reports | patient | pwa | null }',
      'name varies by app: portal.*, staff-pwa.*, reports.*',
      '[access-management revoke-pwa]',
      'bundle_pwa_standard',
      '/api/pwa/login',
      'Team app',
      'Patient app access is already disabled',
    ]) {
      expect(saysPwa(fine), fine).toBe(false)
    }
    // A key list does not excuse a sentence next to it.
    expect(saysPwa('Use: portal | pwa | hr. Your PWA is ready')).toBe(true)
  })
})

describe('no string a person could read says PWA', () => {
  it('in the backend source and the shared packages', () => {
    const found: string[] = []
    for (const { file, label } of SCANNED) {
      if (NOT_A_SCREEN.some((folder) => label.startsWith(folder))) continue
      for (const s of quotedStrings(file)) {
        if (!saysPwa(s.text)) continue
        if (`${label}: ${s.text}` in ALLOWED_STRINGS) continue
        found.push(`${label}:${s.line}  ${JSON.stringify(s.text.slice(0, 120))}`)
      }
    }

    expect(found).toEqual([])
  })

  it('every allowed string is still there (a rename must take its entry out)', () => {
    const present = new Set<string>()
    for (const { file, label } of SCANNED)
      for (const s of quotedStrings(file)) present.add(`${label}: ${s.text}`)

    for (const entry of Object.keys(ALLOWED_STRINGS)) {
      expect(present.has(entry), `allowed, but gone: ${entry}`).toBe(true)
    }
  })

  it('the seeded data says Team app, read from the files themselves (the case that was green while screens said PWA)', () => {
    const bundles = readFileSync(join(BACKEND_SRC, 'config', 'bundles.config.ts'), 'utf8')

    expect(bundles).toContain('Team app - Standard Access')
    expect(bundles).not.toContain('PWA Standard Access')
  })
})

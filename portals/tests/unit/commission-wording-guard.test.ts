/**
 * Guard: no screen says the clinic's own doctors are salaried or earn no commission (walk problems
 * P1-17 and P1-17b).
 *
 * The clinic pays every doctor a percentage of the services they perform (owner, 2026-10-28), and the
 * commission engine has never looked at whether a doctor is internal or external. The screens said
 * otherwise: internal doctors were "salaried staff" who "don't earn commission" and are "typically
 * paid via payroll", while external ones were "billed by commission". This reads the portal's and the
 * HR app's source and fails when one of those sentences comes back. It reads `src` only, so the walk
 * register and the project docs, which quote the old texts, are left alone.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Repo root, from `portals/tests/unit`. */
const ROOT = resolve(__dirname, '../../..')
const SOURCE_DIRS = ['portals/src', 'hr/src']

const FORBIDDEN = [
  'salaried staff',
  'typically paid via payroll',
  'Internal doctor — no commission',
  "don't earn commission",
  'does not receive commission',
  'billed by commission',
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

/** The forbidden phrases `text` contains, whatever their capitals or apostrophe. */
function forbiddenIn(text: string): string[] {
  const plain = text.replace(/[‘’]/g, "'").toLowerCase()
  return FORBIDDEN.filter((phrase) => plain.includes(phrase.toLowerCase()))
}

describe('commission wording guard', () => {
  it('the scan can see each phrase, and reads both apps (so it cannot go blind)', () => {
    for (const phrase of FORBIDDEN)
      expect(forbiddenIn(`x ${phrase.toUpperCase()} y`)).toEqual([phrase])
    expect(forbiddenIn('Internal doctors don’t earn commission')).toEqual(["don't earn commission"])
    expect(forbiddenIn('Every doctor earns commission on the services they perform.')).toEqual([])

    const files = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
    expect(files.some((f) => f.startsWith('portals/src/'))).toBe(true)
    expect(files.some((f) => f.startsWith('hr/src/'))).toBe(true)
    expect(files).toContain('portals/src/features/services/components/service-doctors-section.tsx')
  })

  it('no screen says internal doctors are salaried or earn no commission', () => {
    const offenders = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .map((file) => ({ file, found: forbiddenIn(readFileSync(join(ROOT, file), 'utf8')) }))
      .filter((r) => r.found.length > 0)
      .map((r) => `${r.file}: ${r.found.join(', ')}`)

    expect(
      offenders,
      'Every doctor, internal or external, earns commission on the services they perform. ' +
        'Say that, or say nothing about how a doctor is paid.'
    ).toEqual([])
  })
})

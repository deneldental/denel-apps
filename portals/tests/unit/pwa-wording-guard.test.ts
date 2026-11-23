/**
 * Guard: no screen of the portal or the HR app says "PWA" (Task 4.5, review M10 b).
 *
 * "PWA" is how the code names the phone apps; the people who use the screens know them as the Team
 * app (staff) and the patient app. The walk found it on the Team app Matrix page ("PWA module list
 * saved.", "Blocked from PWA"), the "Patient PWA" tab and the HR Roles picker ("Team app (PWA)").
 * This reads both apps' source with the comments taken out and fails when the word comes back in
 * text a person can read. Code names stay as they are: identifiers such as `PWA_MODULE_GROUPS` or
 * `isPWA`, and the lower-case `pwa` the API uses as the Team app's key and `X-App-Id`, are not the
 * word "PWA" on its own.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
// The shared scanner (Task 4.8): this guard used its own patterns, which a `/*` after a space in a
// string still fooled.
import { withoutComments as withoutAnyComments } from './_source-scan'

/** Repo root, from `portals/tests/unit`. */
const ROOT = resolve(__dirname, '../../..')
const SOURCE_DIRS = ['portals/src', 'hr/src']

/**
 * Where the word on its own is a code name, not text. Each entry: a file and the exact code that
 * holds it. Keep it short: a new entry needs a reason.
 */
const ALLOWED: ReadonlyArray<{ file: string; code: string }> = []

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

/** The lines of `code` that say "PWA" on its own, each trimmed. */
function pwaLines(code: string): string[] {
  return code
    .split('\n')
    .filter((line) => /\bPWA\b/.test(line))
    .map((line) => line.trim())
}

describe('"PWA" wording guard', () => {
  it('the scan can see the word, ignores code names and comments, and reads both apps', () => {
    expect(pwaLines(withoutAnyComments("toast.success('PWA module list saved.')"))).toHaveLength(1)
    expect(pwaLines(withoutAnyComments('<p>Blocked from PWA</p>'))).toHaveLength(1)
    expect(pwaLines(withoutAnyComments('const x = PWA_MODULE_GROUPS // the PWA list'))).toEqual([])
    expect(pwaLines(withoutAnyComments("headers: { 'X-App-Id': 'pwa' }"))).toEqual([])
    expect(pwaLines(withoutAnyComments('/* the PWA */ {/* PWA */} isPWA'))).toEqual([])
    // A string holding "/*" does not hide the code after it — even after a space, which the
    // patterns this guard used to have took for a comment.
    expect(
      pwaLines(
        withoutAnyComments(
          ['<input accept="image/*" />', '<p>Needs a PWA redeploy</p>', '{/* x */}'].join('\n')
        )
      )
    ).toHaveLength(1)
    expect(
      pwaLines(
        withoutAnyComments(
          ["const glob = 'a /* b'", "toast.success('PWA module list saved.')", '/* x */'].join('\n')
        )
      )
    ).toHaveLength(1)

    const files = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
    expect(files.some((f) => f.startsWith('portals/src/'))).toBe(true)
    expect(files.some((f) => f.startsWith('hr/src/'))).toBe(true)
    expect(files).toContain('portals/src/features/access-management/pages/pwa-matrix.tsx')
    expect(files).toContain('hr/src/features/access-management/pages/roles.tsx')
  })

  it('no screen of the portal or the HR app says "PWA"', () => {
    const offenders = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir))).flatMap((file) =>
      pwaLines(withoutAnyComments(readFileSync(join(ROOT, file), 'utf8')))
        .filter((line) => !ALLOWED.some((a) => a.file === file && line.includes(a.code)))
        .map((line) => `${file}: ${line}`)
    )
    expect(
      offenders,
      'Say "Team app" (staff) or "patient app" (patients) where a person reads it; ' +
        'code names and the lower-case `pwa` key stay.'
    ).toEqual([])
  })
})

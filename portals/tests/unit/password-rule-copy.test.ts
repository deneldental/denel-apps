/**
 * One password rule on every screen (production walkthrough P1-16) — a source scan.
 *
 * The rule lives in `@denel/utils` (`checkPasswordPolicy`, `validatePasswordChange`,
 * `MIN_PASSWORD_LENGTH`, `PASSWORD_RULE_HINT`) and the server applies the same function. The
 * screens used to keep their own copies — 8 characters on the reset pages, 10 on Add specialist,
 * Grant login, Add Staff and Edit access, 12 without the word list on the change pages — so a
 * password a screen let through could still be refused, and the screens contradicted each other.
 *
 * Scans the front-end trees that ask for a password (portal, HR app, reports, and the shared
 * `@denel/ui` and `@denel/app-kit` packages; the Team and patient apps sign in by text code and
 * ask for none). Read from source, like route-access.test.ts: importing every screen would pull
 * in the whole app. HR has no browser tests, so this is where its wording is pinned; its rule is
 * the shared function, tested in packages/utils and hr/tests/unit/role-access.test.ts.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = resolve(__dirname, '../../..')
const ROOTS = ['portals/src', 'hr/src', 'reports/src', 'packages/ui/src', 'packages/app-kit/src']

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : []
  })
}

const sources = ROOTS.flatMap((root) => sourceFiles(join(REPO, root))).map((file) => ({
  path: relative(REPO, file).replace(/\\/g, '/'),
  text: readFileSync(file, 'utf8'),
}))

const read = (path: string) => readFileSync(join(REPO, path), 'utf8')

/** Lines that sit within a few lines of the word "password": where a password rule is stated. */
const NEAR = 4
function linesNearPassword(text: string): Array<{ line: number; text: string }> {
  const lines = text.split('\n')
  const mentions = lines.flatMap((l, i) => (/password/i.test(l) ? [i] : []))
  return lines.flatMap((l, i) =>
    mentions.some((m) => Math.abs(m - i) <= NEAR) ? [{ line: i + 1, text: l.trim() }] : []
  )
}

function offences(patterns: RegExp[]): string[] {
  return sources.flatMap(({ path, text }) =>
    linesNearPassword(text)
      .filter(({ text: line }) => patterns.some((p) => p.test(line)))
      .map(({ line, text: content }) => `${path}:${line}: ${content}`)
  )
}

describe('no screen states its own password rule', () => {
  it('no screen states a password rule of 8 or 10 characters', () => {
    expect(
      offences([
        /\b(?:8|10)\s+characters\b/i,
        /\bat least (?:8|10)\b/i,
        /minLength=\{\s*(?:8|10)\s*\}/,
        /\.length\s*<=?\s*(?:8|10)\b/,
        /\.min\(\s*(?:8|10)\b/,
      ])
    ).toEqual([])
  })

  it('none states its own number: the length comes from MIN_PASSWORD_LENGTH and PASSWORD_RULE_HINT', () => {
    expect(
      offences([
        /\b\d+\s+characters\b/i,
        /minLength=\{\s*\d+\s*\}/,
        // A one-time code's maxLength={6} is not a password rule.
        /maxLength=\{\s*\d{2,}\s*\}/,
        /\.length\s*<=?\s*(?:[2-9]|\d{2,})\b/,
        /\.min\(\s*(?:[2-9]|\d{2,})\b/,
      ])
    ).toEqual([])
  })

  it('no screen keeps a password length constant of its own', () => {
    const own = sources.flatMap(({ path, text }) =>
      [...text.matchAll(/\b(?:const|let|var)\s+(\w*password\w*)\s*(?::[^=\n]+)?=\s*\d+/gi)].map(
        (m) => `${path}: ${m[1]}`
      )
    )
    expect(own).toEqual([])
  })

  // Controller ruling (2026-10-29): app-kit keeps no rule and gains no dependency; its old copy
  // (12 to 128 characters, no word list) is gone, and the HR app uses the shared function.
  it('@denel/app-kit keeps no password rule', () => {
    expect(existsSync(join(REPO, 'packages/app-kit/src/auth/password.ts'))).toBe(false)
    expect(sources.filter(({ text }) => /\bvalidateNewPassword\b/.test(text))).toEqual([])
    expect(read('packages/app-kit/src/index.ts')).not.toMatch(/PASSWORD_LENGTH/)
  })
})

describe('every screen that sets a password uses the shared rule', () => {
  const ROLE_ACCESS = 'hr/src/features/staff/role-access.ts'
  // `via`: the screen's check lives in a helper of another module — the screen must call that
  // helper, and the helper's module must call the shared function.
  const SCREENS: Array<{ screen: string; via?: { file: string; fn: string } }> = [
    { screen: 'packages/ui/src/blocks/profile.tsx' },
    {
      screen: 'portals/src/features/auth/pages/change-password/index.tsx',
      via: {
        file: 'portals/src/features/auth/pages/change-password/actions.ts',
        fn: 'changePassword',
      },
    },
    {
      screen: 'portals/src/features/auth/pages/reset-password/index.tsx',
      via: {
        file: 'portals/src/features/auth/pages/reset-password/actions.ts',
        fn: 'resetPassword',
      },
    },
    { screen: 'portals/src/features/auth/pages/forgot-password/index.tsx' },
    { screen: 'portals/src/features/specialists/components/add-specialist-sheet.tsx' },
    { screen: 'portals/src/features/specialists/components/grant-login-dialog.tsx' },
    { screen: 'hr/src/features/auth/pages/change-password.tsx' },
    { screen: 'hr/src/features/auth/pages/forgot-password.tsx' },
    {
      screen: 'hr/src/features/staff/components/team-member-sheet.tsx',
      via: { file: ROLE_ACCESS, fn: 'passwordToSetProblem' },
    },
    {
      screen: 'hr/src/features/staff/components/edit-access-sheet.tsx',
      via: { file: ROLE_ACCESS, fn: 'passwordToSetProblem' },
    },
    {
      screen: 'hr/src/features/staff/components/registrations-panel.tsx',
      via: { file: ROLE_ACCESS, fn: 'approvalAccess' },
    },
    { screen: 'reports/src/pages/auth/reset-password/index.tsx' },
  ]

  /** New-password fields that are not a person's password. */
  const NOT_A_PERSONS_PASSWORD = new Set([
    // The Google OAuth client secret, kept out of the browser's saved passwords.
    'portals/src/features/integrations/components/google-oauth-credentials-card.tsx',
  ])

  /** The source without its import statements: importing the hint is not showing it. */
  const withoutImports = (source: string) =>
    source.replace(/^import\b[\s\S]*?\bfrom\s+['"][^'"]+['"]/gm, '')

  const SHARED_CALL = /\b(?:checkPasswordPolicy|validatePasswordChange)\(/

  it.each(SCREENS)('$screen shows PASSWORD_RULE_HINT and checks with the shared function', ({
    screen,
    via,
  }) => {
    const source = read(screen)
    expect(withoutImports(source)).toMatch(/\bPASSWORD_RULE_HINT\b/)
    if (via) {
      expect(source).toMatch(new RegExp(`\\b${via.fn}\\(`))
      expect(read(via.file)).toMatch(SHARED_CALL)
    } else {
      expect(source).toMatch(SHARED_CALL)
    }
  })

  // My profile (P1-04). The portal page is tested in the browser (profile-page.test.tsx); the HR
  // app has no browser tests, so its wiring is read from source here. What the HR change sends and
  // answers (own mode, so never "you were given") is hr/tests/unit/change-own-password.test.ts.
  it("the HR app's My profile changes the password through changeOwnPassword and the shared form", () => {
    const page = read('hr/src/features/profile/pages/index.tsx')
    expect(page).toContain('<ChangeOwnPasswordForm')
    // app-kit's own changePassword, handed to the tested function.
    expect(page).toMatch(/changeOwnPassword\(\s*changePassword,\s*current,\s*next\s*\)/)
    expect(page).not.toMatch(/you were given/i)
    // Inside the HR layout's group, so every HR-app role reaches it.
    const router = read('hr/src/app/router.tsx')
    const layout = router.indexOf('<HrLayout />')
    const route = router.indexOf('<Route path="/profile" element={<ProfilePage />} />')
    const notFound = router.indexOf('path="*"')
    expect(layout).toBeGreaterThan(-1)
    expect(route).toBeGreaterThan(layout)
    expect(route).toBeLessThan(notFound)
  })

  it('both name menus offer My profile', () => {
    for (const menu of [
      'portals/src/shared/components/user-menu.tsx',
      'hr/src/shared/components/user-menu.tsx',
    ]) {
      expect(read(menu), menu).toMatch(/<Link to="\/profile">[\s\S]{0,120}My profile/)
    }
  })

  it('every new-password field is on one of those screens', () => {
    const listed = new Set(SCREENS.map((s) => s.screen))
    const unlisted = sources
      .filter(({ text }) => /autoComplete=["']new-password["']/.test(text))
      .map(({ path }) => path)
      .filter((path) => !listed.has(path) && !NOT_A_PERSONS_PASSWORD.has(path))
    expect(unlisted).toEqual([])
    // …and every listed screen is found by that test, so a screen cannot leave the list unseen.
    for (const { screen } of SCREENS) {
      expect(read(screen), screen).toMatch(/autoComplete=["']new-password["']/)
    }
  })
})

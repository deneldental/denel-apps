/**
 * Guard: the HR sign-in pages (login, forgot password, change password) announce their problems,
 * name themselves, label every box and use the readable error colour (fix batch F2b, UX-9, UX-25).
 *
 * The HR app has no DOM tests, so this reads the pages' source — with the comments taken out by the
 * real scanner the portal's guard tests use (`portals/tests/unit/_source-scan.ts`: it knows strings,
 * template literals, JSX text and regular expressions from real comments). It fails when
 *   - an error paragraph loses `role="alert"` (a screen-reader user hears nothing when sign-in fails,
 *     including the "your account has been deactivated" sentence);
 *   - the shared shell loses its page heading, or a page stops giving it a title (the pages had no
 *     h1, unlike the portal's);
 *   - a box has no `<Label htmlFor>` of its own;
 *   - an error text goes back to the low-contrast `text-destructive` (3.76:1 on white).
 * The sentences themselves are pinned in packages/app-kit/tests (the mapping) and below.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withoutComments } from '../../../portals/tests/unit/_source-scan'

const read = (relative: string) =>
  withoutComments(readFileSync(resolve(__dirname, '../../src/features/auth', relative), 'utf8'))

const SHELL = read('components/auth-shell.tsx')
const PAGES = {
  'pages/login.tsx': read('pages/login.tsx'),
  'pages/forgot-password.tsx': read('pages/forgot-password.tsx'),
  'pages/change-password.tsx': read('pages/change-password.tsx'),
}

/** The attributes of each `{error && <p …>` paragraph of a page. */
function errorParagraphs(page: string): string[] {
  return [...page.matchAll(/\{error && \(?\s*<p([^>]*)>/g)].map((m) => m[1])
}

describe('the scan finds what it guards', () => {
  it('sees the error paragraphs of each page', () => {
    expect(errorParagraphs(PAGES['pages/login.tsx'])).toHaveLength(1)
    // phone step, code step, new-password step
    expect(errorParagraphs(PAGES['pages/forgot-password.tsx'])).toHaveLength(3)
    expect(errorParagraphs(PAGES['pages/change-password.tsx'])).toHaveLength(1)
  })
})

describe('every problem is announced', () => {
  it.each(Object.entries(PAGES))('%s: each error paragraph is an alert', (_name, page) => {
    for (const attributes of errorParagraphs(page)) expect(attributes).toContain('role="alert"')
  })

  it('and each is the readable error colour, not text-destructive', () => {
    for (const [name, page] of Object.entries(PAGES)) {
      for (const attributes of errorParagraphs(page)) {
        expect(attributes, name).toContain('text-destructive-text')
      }
      expect(page, name).not.toMatch(/text-destructive(?![-\w])/)
    }
  })
})

describe('every page has a heading', () => {
  it('the shell renders the page title as an h1', () => {
    expect(SHELL).toMatch(/title: string/)
    expect(SHELL).toMatch(/<h1[^>]*>\{title\}<\/h1>/)
  })

  it('and the h1 is there for a screen reader without changing the look (sr-only)', () => {
    expect(SHELL).toMatch(/<h1 className="sr-only">\{title\}<\/h1>/)
  })

  it('login says "Sign in", change-password says "Choose a new password"', () => {
    expect(PAGES['pages/login.tsx']).toMatch(/<AuthShell\s+title="Sign in"/)
    expect(PAGES['pages/change-password.tsx']).toMatch(/<AuthShell\s+title="Choose a new password"/)
  })

  it('forgot-password names each step', () => {
    const page = PAGES['pages/forgot-password.tsx']
    expect(page).toMatch(/title=\{TITLES\[step\]\}/)
    for (const title of [
      'Reset your password',
      'Enter the code',
      'Choose a new password',
      'Password updated',
    ]) {
      expect(page).toContain(`'${title}'`)
    }
  })
})

describe('every box is labelled', () => {
  it.each(
    Object.entries(PAGES)
  )('%s: each Input and PasswordInput has a Label of its own', (name, page) => {
    const boxes = [...page.matchAll(/<(?:Input|PasswordInput)\b[^>]*?\bid="([^"]+)"/g)].map(
      (m) => m[1]
    )
    const labels = [...page.matchAll(/<Label htmlFor="([^"]+)"/g)].map((m) => m[1])
    expect(boxes.length, name).toBeGreaterThan(0)
    for (const id of boxes) expect(labels, `${name}: #${id}`).toContain(id)
  })
})

describe('a code that does not arrive (UX-34, the same words as the portal)', () => {
  const page = PAGES['pages/forgot-password.tsx']

  it('the code step says what to expect and what to do, in the shared sentence', () => {
    expect(page).toContain('RESET_CODE_NOTE')
    // The claim "we sent a code" is not made: for a number that is not on an active account nothing is sent.
    expect(page).not.toContain('we just sent you')
  })

  it('and offers to send it again, with the same request the first step makes', () => {
    expect(page).toContain('{RESET_CODE_RESEND_LABEL}')
    expect(page).toContain('onClick={() => void handleResend()}')
    expect(page).toContain('requestCode')
    // One place makes the request (step one and "send again" both call it).
    expect(page.split('/api/staff-portal/forgot-password/request-otp')).toHaveLength(2)
  })
})

/**
 * Guard: the Reset password block of Edit access uses the words and ids of
 * `reset-password-copy.ts` (fix batch F2a, UX-13).
 *
 * The HR app has no DOM tests, so this reads the sheet's source — with the comments taken out by the
 * real scanner the portal's guard tests use (`portals/tests/unit/_source-scan.ts`: it knows strings,
 * template literals, JSX text and regular expressions from real comments) — and fails when the box
 * loses its label, the hint and the problem line stop describing it, the button turns into a bare
 * spinner while it works, or "this staff" comes back.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withoutComments } from '../../../portals/tests/unit/_source-scan'

const SHEET = withoutComments(
  readFileSync(
    resolve(__dirname, '../../src/features/staff/components/edit-access-sheet.tsx'),
    'utf8'
  )
)

/** The Reset password block: from its heading to the "Where they can sign in" block (or the end). */
const BLOCK = (() => {
  const from = SHEET.indexOf('<h4 className="text-sm font-medium">Reset password</h4>')
  const to = SHEET.indexOf('{canAssignAnyRole ? (', from)
  return from >= 0 && to > from ? SHEET.slice(from, to) : '(block not found)'
})()

describe('the scan finds the block it guards', () => {
  it('reads the Reset password block', () => {
    expect(BLOCK).not.toBe('(block not found)')
    expect(BLOCK).toContain('PasswordInput')
  })
})

describe('the box has a name of its own', () => {
  it('a real label tied to the box, in the words "New password for {name}"', () => {
    expect(BLOCK).toContain('<Label htmlFor={RESET_PASSWORD_IDS.input}>')
    expect(BLOCK).toContain('{resetPasswordLabel(staff.fullName)}')
    expect(BLOCK).toMatch(/<PasswordInput\s+id=\{RESET_PASSWORD_IDS\.input\}/)
  })

  it('the hint and the problem line are tied to the box, and have the ids it points at', () => {
    expect(BLOCK).toContain('aria-describedby={resetPasswordDescribedBy(')
    expect(BLOCK).toContain('id={RESET_PASSWORD_IDS.hint}')
    expect(BLOCK).toContain('id={RESET_PASSWORD_IDS.problem}')
    expect(BLOCK).toContain('id={RESET_PASSWORD_IDS.refusal}')
    expect(BLOCK).toContain('id={RESET_PASSWORD_IDS.noAccount}')
  })

  it('the box says it is invalid while the problem line is shown', () => {
    expect(BLOCK).toMatch(/aria-invalid=\{[^}]*\}/)
  })
})

describe('the button keeps its name while it works', () => {
  it('the text is always there, with the spinner beside it', () => {
    // (the spinner may sit in parentheses when the formatter breaks the line)
    expect(BLOCK).toMatch(
      /\{resettingPassword && \(?\s*<Loader2[^>]*\/>\s*\)?\}\s*\{RESET_PASSWORD_BUTTON\}/
    )
  })

  it('the spinner never replaces the text, and the button is never just "Reset"', () => {
    expect(BLOCK).not.toMatch(/resettingPassword \? <Loader2/)
    expect(BLOCK).not.toMatch(/>\s*Reset\s*</)
    expect(BLOCK).not.toMatch(/'Reset'/)
  })
})

describe('"this staff member", never "this staff"', () => {
  it('the block takes its sentences from the module', () => {
    expect(BLOCK).toContain('{RESET_PASSWORD_INTRO}')
    expect(BLOCK).toContain('{NO_SIGN_IN_ACCOUNT}')
  })

  it('the sheet does not say "this staff" anywhere a person reads', () => {
    expect(SHEET).not.toMatch(/this staff(?! member)/i)
  })
})

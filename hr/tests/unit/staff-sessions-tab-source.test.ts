/**
 * Guard: the Sessions tab shows a control only where `session-display.ts` decides it (Task 4.5,
 * review M13 b).
 *
 * The HR app has no DOM tests, so the decisions live in pure functions
 * (tests/unit/staff-sessions.test.ts) and this reads the component's source to make sure it uses
 * them: a Sign out button only for a row whose action is `sign-out`, the all-devices button only
 * when it is `available`, the refusal written where it is `not-allowed`, the address hidden where
 * the server leaves it out, and the viewer's staff:update permission in the rule. A tab edited to
 * always render Sign out fails here.
 */
import { describe, expect, it } from 'vitest'
import { readHrCode } from './_source'

// The CODE of the tab (T1 / 6-6): a string that only sits in a comment no longer satisfies a check.
const TAB = readHrCode('features/staff/components/staff-sessions-tab.tsx')

describe('the Sessions tab uses the decisions', () => {
  it('asks the rule with the viewer’s administrator flag and staff:update permission', () => {
    expect(TAB).toContain('signOutRules(')
    expect(TAB).toMatch(/isAdministrator: isAdmin,/)
    expect(TAB).toMatch(
      /canUpdateStaff: hasPermission\(MODULES\.STAFF as string, ACTIONS\.UPDATE as string\)/
    )
  })

  it('renders a row’s Sign out only when its action is sign-out, and the current-session note otherwise', () => {
    expect(TAB).toContain('const action = rowAction(s, rules)')
    expect(TAB).toContain("{controlsDecided && action.kind === 'sign-out' ? (")
    expect(TAB).toContain("{action.kind === 'current' ? (")
    // One row-level Sign out button, and only that one.
    expect(TAB.split("{pending === s.id ? 'Signing out…' : 'Sign out'}")).toHaveLength(2)
  })

  it('renders the all-devices button only when available, and the reason when not', () => {
    expect(TAB).toContain('const everywhere = everywhereAction(rules, viewingSelf)')
    expect(TAB).toContain("everywhere.kind === 'available' ? (")
    expect(TAB).toContain("everywhere.kind === 'not-allowed' ? (")
    expect(TAB).toContain('{everywhere.note}')
  })

  it('hides the address where the server leaves it out, and says why a list could not load', () => {
    // On your own record the server sends your addresses (Task 4.8), so the tab shows them.
    expect(TAB).toContain('addressIsHidden(isAdmin, targetRole, viewingSelf)')
    expect(TAB).toContain('describeAddress(s.ipAddress, { hidden: addressHidden })')
    expect(TAB).toContain('setFailure(loadFailure(res))')
  })
})

describe('the sessions action carries the server’s refusal code to the tab', () => {
  const ACTIONS = readHrCode('lib/actions/staff.ts')

  it('getStaffSessions passes `code` on, so a NOT_ALLOWED answer reads as one (loadFailure)', () => {
    expect(ACTIONS).toMatch(
      /export async function getStaffSessions[\s\S]*?return \{ success: res\.success, data: res\.data \?\? \[\], error: res\.error, code: res\.code \}/
    )
    expect(TAB).toContain('loadFailure(res)')
  })
})

// Fix batch F2b: UX-20 (one word for a device), UX-33 (focus and announcements), UX-25 (readable errors).
describe('the tab speaks of devices, announces once, and keeps focus on the page', () => {
  it('the row in use says "This device", as My profile does (not "This session")', () => {
    expect(TAB).toMatch(/>\s*This device\s*</)
    expect(TAB).not.toMatch(/This session/)
  })

  it('the count of devices signed out is told with the tab’s own list (devices, not sign-ins)', () => {
    expect(TAB).toContain('deviceCount(')
    expect(TAB).toMatch(/signedOutEverywhereMessage\(\{[^}]*devices[^}]*\}\)/)
  })

  it('the success sentence is announced by the status line only (no toast says it again)', () => {
    expect(TAB).not.toMatch(/from 'sonner'|toast\./)
    expect(TAB).toMatch(/role="status"\s+aria-live="polite"/)
  })

  it('the title is a real heading that can take focus, and focus goes to it after a sign-out', () => {
    expect(TAB).toMatch(/<CardTitle[^>]*ref=\{headingRef\}/)
    expect(TAB).toMatch(/<CardTitle[^>]*tabIndex=\{-1\}/)
    expect(TAB).toMatch(/<CardTitle[^>]*role="heading"/)
    // After the outcome is known the row (or the page's other controls) may be gone: focus is kept.
    expect(TAB).toMatch(
      /useEffect\(\(\) => \{\s*if \(!announcement\) return\s*headingRef\.current\?\.focus\(\)\s*\}, \[announcement\]\)/
    )
  })

  it('errors use the readable error colour, not the button red', () => {
    expect(TAB).not.toMatch(/text-destructive(?![-\w])/)
    expect(TAB).toContain('text-destructive-text')
  })
})

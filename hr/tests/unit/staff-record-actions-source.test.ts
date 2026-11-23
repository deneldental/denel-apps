/**
 * Guard: the staff list's Deactivate / Reactivate and Delete, and the Access tab's Offboard, offer and
 * say only what `role-access.ts` decides (Task 4.8, "Deactivated means deactivated").
 *
 * The HR app has no DOM tests, so the decisions and the words live in pure functions
 * (tests/unit/role-access.test.ts) and this reads the components' source to make sure they use them:
 * the refusal written beside a disabled control, the confirmation from the decision, the result
 * announced in a polite live region, and the viewer's own login known so their own record is never
 * offered. A screen edited back to its old sentences, or to offering Delete to everyone, fails here.
 */
import { describe, expect, it } from 'vitest'
import { readHrCode } from './_source'

// The CODE of the screens (T1 / 6-6): a string that only sits in a comment no longer satisfies a check.
const LIST = readHrCode('features/staff/pages/staff.tsx')
const ACCESS = readHrCode('features/staff/components/permissions-tab.tsx')

describe('the staff list uses the decisions', () => {
  it('asks the rules with the viewer’s own login, administrator flag and right to offboard', () => {
    expect(LIST).toContain('staffRecordRules(')
    expect(LIST).toMatch(/const \{ user \} = useAuth\(\)/)
    expect(LIST).toMatch(/canOffboard: hasPermission\(\s*MODULES\.ACCESS_MANAGEMENT as string,/)
    // The 4.5 rules alone (which know nothing of your own record or of offboarding) are gone.
    expect(LIST).not.toContain('loginActionRules(')
  })

  it('takes every confirmation and every result from role-access.ts', () => {
    expect(LIST).toContain('statusChangeConfirmation(')
    expect(LIST).toContain('deleteConfirmation(')
    expect(LIST).toContain('statusChangedMessage(')
    expect(LIST).toContain('deletedMessage(')
    // The old sentences, which promised less (or more) than happens, are gone.
    expect(LIST).not.toContain('sign in to the portal. The record stays on file')
    expect(LIST).not.toContain('All in one transaction')
    expect(LIST).not.toContain('soft-deletes')
  })

  it('announces the result in a polite live region, not only a passing toast', () => {
    expect(LIST).toMatch(/role="status"\s+aria-live="polite"/)
    expect(LIST).not.toMatch(/toast\.success\(\s*target\.isActive \?/)
  })
})

describe('the Access tab’s Offboard uses the decision', () => {
  it('disables Offboard on your own record and for anyone but an Administrator, with the reason written', () => {
    expect(ACCESS).toContain('offboardRule(')
    expect(ACCESS).toContain('{refusal}')
    // A suspended login is no longer read as "already offboarded": deactivating suspends it too.
    expect(ACCESS).not.toContain('Already offboarded')
    expect(ACCESS).not.toContain('disabled={banned}')
  })
})

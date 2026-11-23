/**
 * Guard (sec-1, fix batch S1): the Identity sheet locks the phone number and the e-mail of a person
 * whose login only an Administrator may manage, and says why.
 *
 * The HR app has no DOM tests, so the decision lives in a pure function (`contactFieldsRule`, tested in
 * tests/unit/role-access.test.ts) and this reads the sheet's source to make sure it uses it: both
 * inputs disabled by it, its sentence written beside them, the viewer's own login known so their own
 * record is never locked, and a locked pair left out of the request. A sheet edited back to plain
 * inputs fails here.
 */
import { describe, expect, it } from 'vitest'
import { readHrCode } from './_source'

// The CODE of the sheet (T1 / 6-6): a string that only sits in a comment no longer satisfies a check.
const SHEET = readHrCode('features/staff/components/edit-identity-sheet.tsx')

describe('the Identity sheet uses the contact decision', () => {
  it('asks the rule with the viewer’s administrator flag and own login, and the record’s login and role', () => {
    expect(SHEET).toContain('contactFieldsRule(')
    expect(SHEET).toMatch(/const \{ isAdmin, isLoading: permissionsLoading \} = usePermissions\(\)/)
    expect(SHEET).toMatch(/const \{ user \} = useAuth\(\)/)
    expect(SHEET).toMatch(/loginRole: staff\.loginRole \?\? staff\.role/)
  })

  it('locks exactly when the rule gives a sentence, and not before the viewer is known', () => {
    expect(SHEET).toContain('const contactLocked = contactRefusal !== null')
    expect(SHEET).toMatch(/permissionsLoading \|\| !viewerId\s*\? null\s*: contactFieldsRule\(/)
  })

  it('disables the e-mail and the phone inputs by the rule — each its own, up to its closing tag', () => {
    // (?:(?!\/>)[\s\S])*? stays inside one <Input … />, so one input's disabled cannot stand in for the other's.
    expect(SHEET).toMatch(/id="edit-email"(?:(?!\/>)[\s\S])*?disabled=\{contactLocked\}/)
    expect(SHEET).toMatch(/id="edit-phone"(?:(?!\/>)[\s\S])*?disabled=\{contactLocked\}/)
  })

  it('writes the rule’s sentence beside the fields', () => {
    expect(SHEET).toMatch(/\{contactRefusal &&[\s\S]*?\{contactRefusal\}/)
  })

  it('leaves a locked pair out of the request, and out of the screen’s own checks', () => {
    expect(SHEET).toContain('contactPayload(contactLocked,')
    expect(SHEET).toMatch(/if \(!contactLocked\) \{[\s\S]*?Email looks invalid/)
    // The old payload sent them unconditionally.
    expect(SHEET).not.toMatch(/email: emailTrimmed \|\| null,\s*phone: phoneTrimmed \|\| null,/)
  })
})

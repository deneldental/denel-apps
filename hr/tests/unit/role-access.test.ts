/**
 * The decisions behind the HR screens that hand out roles and first passwords
 * (D15 / D16): what a person may be offered, what a role control shows, and when a registration
 * can be approved. Pure functions, so they run without a browser.
 *
 * The server enforces every one of these rules independently
 * (backend/tests/integration/role-assignment-authority.test.ts); these tests pin that the screens
 * offer exactly what the server will accept, and nothing it will refuse.
 */
import {
  ELEVATED_NO_ROLE,
  LOGIN_ACTION_REFUSALS,
  offboardRule,
  ROLE_DELEGATION_REFUSAL,
} from '@denel/rbac'
import { checkPasswordPolicy } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { roleOptionsFor } from '@/features/staff/__mock__/team-members'
import {
  approvalAccess,
  contactFieldsRule,
  contactPayload,
  deleteConfirmation,
  deletedMessage,
  loginActionRules,
  passwordToSetProblem,
  roleControlFor,
  staffRecordRules,
  statusChangeConfirmation,
  statusChangedMessage,
  wizardRoleOptions,
} from '@/features/staff/role-access'

const ids = (options: ReadonlyArray<{ value: string }>) => options.map((o) => o.value).sort()

describe('which roles a person is offered', () => {
  it('an administrator is offered every assignable role, and never doctor', () => {
    expect(ids(roleOptionsFor(true))).toEqual(
      ['admin', 'external_trainer', 'hr_admin', 'lab_technician', 'receptionist', 'staff'].sort()
    )
  })

  it('an HR administrator is offered only staff, receptionist and lab technician', () => {
    expect(ids(roleOptionsFor(false))).toEqual(['lab_technician', 'receptionist', 'staff'])
  })

  it('the Add Staff wizard offers the same sets, with its own hints', () => {
    const all = wizardRoleOptions(true)
    expect(ids(all)).toEqual(ids(roleOptionsFor(true)))
    expect(ids(wizardRoleOptions(false))).toEqual(ids(roleOptionsFor(false)))
    for (const option of all) expect(option.hint.length).toBeGreaterThan(0)
  })
})

describe('what the role control on Edit access shows', () => {
  it('lets an administrator edit any role except doctor', () => {
    for (const role of [null, 'staff', 'receptionist', 'admin', 'hr_admin', 'external_trainer']) {
      expect(roleControlFor(role, true), String(role)).toEqual({ kind: 'editable' })
    }
  })

  it('shows doctor read-only to everyone, pointing at Specialists', () => {
    for (const canAssignAny of [true, false]) {
      expect(roleControlFor('doctor', canAssignAny)).toEqual({
        kind: 'specialist-only',
        label: 'Doctor',
      })
    }
  })

  it('lets an HR administrator edit people who hold an everyday role or none', () => {
    for (const role of [null, undefined, 'staff', 'receptionist', 'lab_technician']) {
      expect(roleControlFor(role, false), String(role)).toEqual({ kind: 'editable' })
    }
  })

  it.each([
    ['admin', 'Administrator'],
    ['hr_admin', 'HR Administrator'],
    ['external_trainer', 'External Trainer'],
  ])('shows %s read-only to an HR administrator', (role, label) => {
    expect(roleControlFor(role, false)).toEqual({ kind: 'admin-only', label })
  })

  it('shows an unrecognised role read-only to an HR administrator, as it is', () => {
    expect(roleControlFor('some_custom_role', false)).toEqual({
      kind: 'admin-only',
      label: 'some_custom_role',
    })
  })

  // S1 follow-up (F2a): a login with NO role that an Administrator gave access of its own (a bundle,
  // or the portal or HR app as an exception) is reported as `loginRole: ELEVATED_NO_ROLE`. The server
  // refuses an HR administrator who tries to give such a login a role (routes/access-management.ts),
  // so the sheet shows the control as Administrator-only instead of offering what it would refuse.
  describe('a login with no role that an Administrator gave access of its own', () => {
    it('is Administrator-only to an HR administrator, with the reason and the usual sentence', () => {
      const control = roleControlFor(null, false, ELEVATED_NO_ROLE)
      expect(control).toMatchObject({ kind: 'admin-only', label: 'No role' })
      expect(control).toHaveProperty(
        'why',
        'An administrator gave this person access of their own, so only an administrator can change their role.'
      )
      // The sentence the server answers with: shown beside the control by the sheet.
      expect(ROLE_DELEGATION_REFUSAL).toMatch(/^Only an administrator can do that./)
    })

    it('is still editable by an Administrator', () => {
      expect(roleControlFor(null, true, ELEVATED_NO_ROLE)).toEqual({ kind: 'editable' })
    })

    it('a plain no-role login is still editable by an HR administrator', () => {
      expect(roleControlFor(null, false, null)).toEqual({ kind: 'editable' })
      expect(roleControlFor(null, false, undefined)).toEqual({ kind: 'editable' })
    })

    it.each([
      'staff',
      'receptionist',
      'lab_technician',
    ])('the login role %s is editable by an HR administrator, as before', (loginRole) => {
      expect(roleControlFor(loginRole, false, loginRole)).toEqual({ kind: 'editable' })
    })

    it('Better Auth’s own admin column counts: a login judged "admin" with no RBAC role is Administrator-only', () => {
      expect(roleControlFor(null, false, 'admin')).toEqual({
        kind: 'admin-only',
        label: 'Administrator',
      })
    })

    it('the role the login is judged by wins over the stored one', () => {
      expect(roleControlFor('staff', false, 'hr_admin')).toEqual({
        kind: 'admin-only',
        label: 'HR Administrator',
      })
    })
  })
})

describe('when a registration can be approved', () => {
  const email = 'new.hire@clinic.test'
  /** A first password the one password rule accepts (P1-16). */
  const strong = 'Kumasi-Mango-Rain-42'

  it('a Team-app-only role, or no role, needs nothing more and sends no password', () => {
    for (const role of ['none', 'staff', 'lab_technician']) {
      const a = approvalAccess({ role, registrantEmail: '', initialPassword: 'ignored' })
      expect(a, role).toEqual({
        needsPassword: false,
        missingEmail: false,
        passwordError: null,
        canApprove: true,
        passwordToSend: undefined,
      })
    }
  })

  it.each([
    'receptionist',
    'admin',
    'hr_admin',
    'external_trainer',
  ])('%s needs an e-mail and a first password the rule accepts', (role) => {
    expect(approvalAccess({ role, registrantEmail: email, initialPassword: '' }).canApprove).toBe(
      false
    )
    expect(
      approvalAccess({ role, registrantEmail: email, initialPassword: strong.slice(9) }).canApprove
    ).toBe(false)
    const ok = approvalAccess({ role, registrantEmail: email, initialPassword: strong })
    expect(ok.canApprove).toBe(true)
    expect(ok.passwordError).toBeNull()
    expect(ok.passwordToSend).toBe(strong)
  })

  it('cannot be approved for a password role when the registrant gave no e-mail, whatever the password', () => {
    const a = approvalAccess({
      role: 'receptionist',
      registrantEmail: '   ',
      initialPassword: strong,
    })
    expect(a.missingEmail).toBe(true)
    expect(a.canApprove).toBe(false)
  })

  // The server checks the first password with checkPasswordPolicy(password, the registrant's
  // e-mail) (routes/staff-registration.ts); the button lets through exactly what it accepts.
  it.each([
    ['one under 12 characters', 'Short-pass1'],
    ['twelve of one character', 'x'.repeat(12)],
    ['one with an easy word in it', 'my-clinic-phrase-77'],
    ["one containing the registrant's e-mail", 'new.hire-blue-river'],
  ])('refuses %s, in the words of the one rule', (_label, initialPassword) => {
    const a = approvalAccess({ role: 'receptionist', registrantEmail: email, initialPassword })
    expect(a.canApprove).toBe(false)
    expect(a.passwordError).toBe(checkPasswordPolicy(initialPassword, email).error)
  })

  it('sends the first password exactly as typed, and checks exactly that', () => {
    // The approval sends what was typed (no trimming), and the server checks that text.
    const a = approvalAccess({
      role: 'receptionist',
      registrantEmail: email,
      initialPassword: '  Short-pass1  ',
    })
    expect(a.passwordToSend).toBe('  Short-pass1  ')
    expect(a.passwordError).toBe(checkPasswordPolicy('  Short-pass1  ', email).error ?? null)
  })

  it('reports a refused password only for a role that needs one', () => {
    expect(
      approvalAccess({ role: 'receptionist', registrantEmail: email, initialPassword: 'short' })
        .passwordError
    ).toBe(checkPasswordPolicy('short').error)
    expect(
      approvalAccess({ role: 'staff', registrantEmail: email, initialPassword: 'short' })
        .passwordError
    ).toBeNull()
  })
})

// Add Staff and Edit access trim what is typed before sending it (the server then checks that
// text with the one rule, against the login's e-mail): the screens must judge the same text.
describe('a password an HR screen sets for someone else', () => {
  const email = 'kofi.mensah@clinic.test'

  it('passes a password the rule accepts, with or without spaces around it', () => {
    expect(passwordToSetProblem('Kumasi-Mango-Rain-42', email)).toBeNull()
    expect(passwordToSetProblem('  Kumasi-Mango-Rain-42  ', email)).toBeNull()
  })

  it('judges the trimmed text: spaces cannot make up the length', () => {
    expect(passwordToSetProblem('  Short-pass1  ', email)).toBe(
      checkPasswordPolicy('Short-pass1').error
    )
  })

  it.each([
    ['nothing at all', '   '],
    ['an easy word', 'my-clinic-phrase-77'],
    ['twelve of one character', 'x'.repeat(12)],
  ])('refuses %s, in the words of the one rule', (_label, typed) => {
    expect(passwordToSetProblem(typed, email)).toBe(checkPasswordPolicy(typed.trim()).error)
  })

  it("refuses a password containing the login's e-mail when the screen has it", () => {
    expect(passwordToSetProblem('kofi.mensah-blue-river', email)).toBe(
      checkPasswordPolicy('kofi.mensah-blue-river', email).error
    )
    // Edit access has no e-mail to give: the server checks that part and its sentence is shown.
    expect(passwordToSetProblem('kofi.mensah-blue-river')).toBeNull()
  })
})

// OQ-5a, extended (review I2): resetting a password, deactivating or reactivating, and deleting a
// staff record take over or cut off a LOGIN, so they follow the sign-out rule. The server refuses
// with these same sentences (backend/tests/routes/staff-login-actions.test.ts); the screens show
// them beside the disabled control.
describe('what the login actions offer (reset password, deactivate, delete, change phone / e-mail)', () => {
  const REFUSED = {
    resetPassword: "Only an Administrator can reset this person's password.",
    changeStatus: 'Only an Administrator can deactivate or reactivate this person.',
    // sec-1: the number and the address are how the person signs in and recovers their password.
    changeContact:
      "Only an Administrator can change this person's phone number or email, because it is how they sign in and recover their password.",
    delete: "Only an Administrator can delete this person's staff record.",
  }
  const OPEN = { resetPassword: null, changeStatus: null, changeContact: null, delete: null }

  it.each([
    'doctor',
    'hr_admin',
    'external_trainer',
    'admin',
    'clinic_manager',
  ])('an HR administrator is refused all three for %s, with the reason', (role) => {
    expect(loginActionRules(false, role, true)).toEqual(REFUSED)
  })

  it.each([
    'staff',
    'receptionist',
    'lab_technician',
    null,
  ])('an HR administrator keeps all three for %s', (role) => {
    expect(loginActionRules(false, role, true)).toEqual(OPEN)
  })

  it('a record with no login has no login to take over: nothing is refused for it', () => {
    expect(loginActionRules(false, 'doctor', false)).toEqual(OPEN)
  })

  it('an administrator is refused nothing', () => {
    for (const role of ['doctor', 'hr_admin', 'external_trainer', 'admin', 'staff', null]) {
      expect(loginActionRules(true, role, true), String(role)).toEqual(OPEN)
    }
  })

  // sec-10: a login with no role that an Administrator gave extras (the backend reports it as a role
  // HR may not manage) is refused like a Doctor — whatever name the server gives that role.
  it('an HR administrator is refused all four for a no-role login an Administrator gave extras', () => {
    expect(loginActionRules(false, ELEVATED_NO_ROLE, true)).toEqual(REFUSED)
  })
})

// sec-1 — the phone number and the e-mail on the Identity sheet. They are how a person with a login
// signs in and recovers their password, so the sheet locks them for the people an HR administrator
// may not manage, writes the server's sentence beside them, and leaves everyone else's open. The
// server refuses a change with the same sentence (backend/tests/routes/staff-contact-guard.test.ts).
describe('the phone number and e-mail fields of the Identity sheet', () => {
  const REFUSAL =
    "Only an Administrator can change this person's phone number or email, because it is how they sign in and recover their password."
  const ADMIN = { isAdministrator: true, userId: 'login-admin' }
  const HR = { isAdministrator: false, userId: 'login-hr' }
  const record = (over: Partial<{ userId: string | null; loginRole: string | null }> = {}) => ({
    userId: 'login-ama',
    loginRole: 'receptionist',
    ...over,
  })

  it.each([
    'doctor',
    'hr_admin',
    'external_trainer',
    'admin',
    'clinic_manager',
    ELEVATED_NO_ROLE,
  ])('are locked for an HR administrator on %s, with the reason written beside them', (loginRole) => {
    expect(contactFieldsRule(HR, record({ loginRole }))).toBe(REFUSAL)
  })

  it.each([
    'staff',
    'receptionist',
    'lab_technician',
    null,
  ])('stay open for an HR administrator on %s', (loginRole) => {
    expect(contactFieldsRule(HR, record({ loginRole }))).toBeNull()
  })

  it('stay open for a record with no login: there is nothing to take over', () => {
    expect(contactFieldsRule(HR, record({ userId: null, loginRole: null }))).toBeNull()
    expect(contactFieldsRule(HR, record({ userId: null, loginRole: 'doctor' }))).toBeNull()
  })

  it('stay open for an Administrator, on anyone', () => {
    for (const loginRole of ['doctor', 'hr_admin', 'admin', 'staff', ELEVATED_NO_ROLE, null]) {
      expect(contactFieldsRule(ADMIN, record({ loginRole })), String(loginRole)).toBeNull()
    }
  })

  it('stay open on your own record, whatever your role (the server allows it too)', () => {
    expect(contactFieldsRule(HR, record({ userId: HR.userId, loginRole: 'hr_admin' }))).toBeNull()
  })

  it('stay open until the viewer is known; the server decides', () => {
    expect(contactFieldsRule(null, record({ loginRole: 'doctor' }))).toBeNull()
  })

  it('the sentence is the shared one', () => {
    expect(LOGIN_ACTION_REFUSALS.changeContact).toBe(REFUSAL)
  })
})

// What the identity sheet sends. The Identity sheet used to send the whole block every time it saved;
// a locked pair of fields is left out of the request altogether, so a stored value that does not
// pass the screen's own checks cannot stop the rest of the sheet from being saved.
describe('what the Identity sheet sends for the phone number and e-mail', () => {
  it('sends them when they are open', () => {
    expect(contactPayload(false, { email: ' a@b.co ', phone: ' 0240000001 ' })).toEqual({
      email: 'a@b.co',
      phone: '0240000001',
    })
    expect(contactPayload(false, { email: '', phone: '' })).toEqual({ email: null, phone: null })
  })

  it('leaves both out when they are locked', () => {
    expect(contactPayload(true, { email: 'a@b.co', phone: '0240000001' })).toEqual({})
  })
})

// Task 4.8 — "Deactivated means deactivated": deactivating, reactivating and deleting a staff record,
// as the staff list offers them. Deactivating now suspends the person's login (they cannot sign in to
// any app until reactivated); the HR app's Delete for someone with a login offboards them, which only
// an Administrator may do; and nobody acts on their own account. The server refuses all of it with
// the same sentences (backend/tests/routes/staff-login-actions.test.ts).
describe('what the staff list offers for a record (deactivate / reactivate, delete)', () => {
  const ADMIN = { isAdministrator: true, canOffboard: true, userId: 'login-admin' }
  const HR = { isAdministrator: false, canOffboard: false, userId: 'login-hr' }
  const member = (
    over: Partial<{ userId: string | null; loginRole: string | null; isActive: boolean }>
  ) => ({
    userId: 'login-ama',
    loginRole: 'receptionist',
    isActive: true,
    ...over,
  })
  const OPEN = { changeStatus: null, delete: null }

  it('nobody deactivates or deletes their own account, whatever their role', () => {
    for (const viewer of [ADMIN, HR]) {
      const own = member({
        userId: viewer.userId,
        loginRole: viewer.isAdministrator ? 'admin' : 'hr_admin',
      })
      expect(staffRecordRules(viewer, own), viewer.userId).toEqual({
        changeStatus: 'You cannot deactivate your own account.',
        delete: 'You cannot delete your own account.',
      })
    }
  })

  it('an administrator may reactivate their own record if it is ever inactive', () => {
    expect(
      staffRecordRules(ADMIN, member({ userId: ADMIN.userId, loginRole: 'admin', isActive: false }))
    ).toEqual({
      changeStatus: null,
      delete: 'You cannot delete your own account.',
    })
  })

  it('an administrator may do both to anyone else', () => {
    for (const loginRole of ['doctor', 'hr_admin', 'external_trainer', 'admin', 'staff', null]) {
      expect(staffRecordRules(ADMIN, member({ loginRole })), String(loginRole)).toEqual(OPEN)
    }
    expect(staffRecordRules(ADMIN, member({ userId: null, loginRole: null }))).toEqual(OPEN)
  })

  it('an HR administrator may deactivate the people whose role they manage, but deleting someone with a login offboards them, which needs an Administrator', () => {
    for (const loginRole of ['staff', 'receptionist', 'lab_technician', null]) {
      expect(staffRecordRules(HR, member({ loginRole })), String(loginRole)).toEqual({
        changeStatus: null,
        delete:
          'Only an Administrator can delete someone who has a login. Deactivate them instead.',
      })
    }
  })

  it('an HR administrator may delete a record with no login', () => {
    expect(staffRecordRules(HR, member({ userId: null, loginRole: null }))).toEqual(OPEN)
  })

  it('an HR administrator is refused both for someone only an Administrator may manage, without advice they cannot follow', () => {
    for (const loginRole of ['doctor', 'hr_admin', 'external_trainer', 'admin', 'clinic_manager']) {
      expect(staffRecordRules(HR, member({ loginRole })), loginRole).toEqual({
        changeStatus: 'Only an Administrator can deactivate or reactivate this person.',
        delete: "Only an Administrator can delete this person's staff record.",
      })
    }
  })

  it('while the viewer is not yet known, only the server decides', () => {
    expect(staffRecordRules(null, member({ loginRole: 'doctor' }))).toEqual(OPEN)
  })
})

describe('the deactivate / reactivate confirmation says what happens, in plain words', () => {
  it('deactivating someone with a login: signed out everywhere, no sign-in until reactivated, records kept', () => {
    expect(
      statusChangeConfirmation({ name: 'Ama Owusu', activating: false, hasLogin: true })
    ).toEqual({
      title: 'Deactivate Ama Owusu?',
      description:
        'Ama Owusu will be signed out everywhere and will not be able to sign in to any app until you reactivate them. Their records are kept.',
      confirmLabel: 'Deactivate',
      destructive: true,
    })
  })

  it('deactivating someone with no login says there is nothing to sign out', () => {
    expect(
      statusChangeConfirmation({ name: 'Kofi Mensah', activating: false, hasLogin: false })
        .description
    ).toBe(
      "Kofi Mensah's record is marked inactive. They have no login, so there is nothing to sign out. Their records are kept."
    )
  })

  it('reactivating: they can sign in again with the access they had', () => {
    expect(
      statusChangeConfirmation({ name: 'Ama Owusu', activating: true, hasLogin: true })
    ).toEqual({
      title: 'Reactivate Ama Owusu?',
      description: 'Ama Owusu will be able to sign in again, with the access they had before.',
      confirmLabel: 'Reactivate',
      destructive: false,
    })
    expect(
      statusChangeConfirmation({ name: 'Kofi Mensah', activating: true, hasLogin: false })
        .description
    ).toBe("Kofi Mensah's record is marked active again. They have no login yet.")
  })
})

describe('the delete confirmation says what happens, in plain words', () => {
  it('someone with a login: archived, cannot sign in, role and app access removed, and how to stop access for now instead', () => {
    expect(deleteConfirmation({ name: 'Ama Owusu', hasLogin: true })).toEqual({
      title: 'Delete Ama Owusu?',
      description:
        'Their record is archived and they cannot sign in. Their role and app access are removed too. This cannot be undone from the HR app; to stop their access only for now, deactivate them instead.',
      confirmLabel: 'Delete staff member',
    })
  })

  it('a record with no login: archived', () => {
    expect(deleteConfirmation({ name: 'Kofi Mensah', hasLogin: false }).description).toBe(
      'Their record is archived and they cannot sign in. This cannot be undone from the HR app.'
    )
  })
})

describe('what the staff list announces afterwards', () => {
  it('deactivated: signed out everywhere and no sign-in until reactivated — or nothing to sign out', () => {
    expect(
      statusChangedMessage({
        name: 'Ama Owusu',
        activating: false,
        login: { state: 'suspended', changed: true, heldBy: 'staff-record' },
      })
    ).toBe(
      'Ama Owusu is deactivated and signed out everywhere. They cannot sign in to any app until you reactivate them.'
    )
    // Already suspended for another reason: still signed out, still no sign-in.
    expect(
      statusChangedMessage({
        name: 'Ama Owusu',
        activating: false,
        login: { state: 'suspended', changed: false, heldBy: 'other' },
      })
    ).toBe(
      'Ama Owusu is deactivated and signed out everywhere. They cannot sign in to any app until you reactivate them.'
    )
    expect(
      statusChangedMessage({
        name: 'Kofi Mensah',
        activating: false,
        login: { state: 'none', changed: false, heldBy: null },
      })
    ).toBe('Kofi Mensah is deactivated. They have no login, so there was nothing to sign out.')
  })

  it('reactivated: can sign in again, or still cannot and why, in words an HR administrator can act on', () => {
    const reactivated = (login: Parameters<typeof statusChangedMessage>[0]['login']) =>
      statusChangedMessage({ name: 'Ama Owusu', activating: true, login })

    expect(reactivated({ state: 'open', changed: true, heldBy: null })).toBe(
      'Ama Owusu is active again and can sign in.'
    )
    expect(reactivated({ state: 'open', changed: false, heldBy: null })).toBe(
      'Ama Owusu is active again and can sign in.'
    )
    expect(reactivated({ state: 'suspended', changed: false, heldBy: 'specialist' })).toBe(
      'Ama Owusu is active again, but still cannot sign in: their specialist record is inactive. An Administrator can reactivate it in the portal, under Specialists.'
    )
    expect(reactivated({ state: 'suspended', changed: false, heldBy: 'staff-record' })).toBe(
      'Ama Owusu is active again, but still cannot sign in: another staff record with the same login is inactive or deleted.'
    )
    expect(reactivated({ state: 'suspended', changed: false, heldBy: 'other' })).toBe(
      'Ama Owusu is active again, but still cannot sign in: their login was deactivated separately, for example when they were offboarded.'
    )
    expect(reactivated({ state: 'none', changed: false, heldBy: null })).toBe(
      'Ama Owusu is active again. They have no login yet.'
    )
  })

  it('when the server says nothing about the login, only the record is mentioned', () => {
    expect(statusChangedMessage({ name: 'Ama Owusu', activating: false, login: undefined })).toBe(
      'Ama Owusu is deactivated.'
    )
    expect(statusChangedMessage({ name: 'Ama Owusu', activating: true, login: undefined })).toBe(
      'Ama Owusu is active again.'
    )
  })

  it('deleted: archived and no sign-in', () => {
    expect(deletedMessage('Ama Owusu')).toBe(
      'Ama Owusu is deleted. Their record is archived and they cannot sign in.'
    )
  })
})

describe('the Access tab’s Offboard button', () => {
  it('is never offered on your own record, and only to an Administrator, with the reason written', () => {
    expect(offboardRule({ canOffboard: true, viewingSelf: true })).toBe(
      'You cannot offboard yourself.'
    )
    expect(offboardRule({ canOffboard: false, viewingSelf: true })).toBe(
      'You cannot offboard yourself.'
    )
    expect(offboardRule({ canOffboard: false, viewingSelf: false })).toBe(
      'Only an Administrator can offboard someone.'
    )
    expect(offboardRule({ canOffboard: true, viewingSelf: false })).toBeNull()
  })
})

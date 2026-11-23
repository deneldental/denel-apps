/**
 * The decisions behind the HR screens that hand out roles and first passwords (D15 / D16).
 *
 * Pulled out of the components so they can be tested without a browser. The server enforces every
 * rule independently; these decide only what the screens OFFER and when they let a button through,
 * so that what a person is shown is exactly what the server will accept.
 */
import { ELEVATED_NO_ROLE, stillCannotSignIn } from '@denel/rbac'
import { checkPasswordPolicy } from '@denel/utils'
import type { LoginOutcome } from '@/lib/actions/staff'
import {
  canManageLoginOf,
  HR_ASSIGNABLE_ROLES,
  LOGIN_ACTION_REFUSALS,
  OWN_ACCOUNT_REFUSALS,
  ROLE_NAMES,
  roleLabel,
  roleSignsInWithPassword,
} from '@/lib/modules'
import { roleOptionsFor, SPECIALIST_ONLY_ROLES, TEAM_ROLE_OPTIONS } from './__mock__/team-members'

// ── The Add Staff wizard's role picker ──────────────────────────────────────────

/**
 * The system roles the Add Staff wizard can onboard, with the hint shown under the picker. The
 * role decides what the person can do and where they sign in; everyone onboarded here also keeps
 * the Team app for their own payslips, requests and training. `doctor` is absent because doctors
 * are made by Add specialist.
 */
export const WIZARD_ROLES = [
  {
    value: 'staff',
    label: ROLE_NAMES.staff,
    hint: 'Payslips, requests, training and attendance in the Team app.',
  },
  {
    value: 'receptionist',
    label: ROLE_NAMES.receptionist,
    hint: 'Front-desk work in the clinic portal: patients, appointments and payments.',
  },
  {
    value: 'lab_technician',
    label: ROLE_NAMES.lab_technician,
    hint: 'Lab cases in the Team app.',
  },
  {
    value: 'hr_admin',
    label: ROLE_NAMES.hr_admin,
    hint: 'Staff records, payroll, tax, performance and training in the HR app.',
  },
  {
    value: 'external_trainer',
    label: ROLE_NAMES.external_trainer,
    hint: 'Training authoring in the HR app only.',
  },
  {
    value: 'admin',
    label: ROLE_NAMES.admin,
    hint: 'Full access to the clinic portal and the HR app.',
  },
] as const

export type WizardRole = (typeof WIZARD_ROLES)[number]

/** The wizard roles this person may give: everything for an administrator, the everyday three otherwise. */
export function wizardRoleOptions(canAssignAnyRole: boolean): readonly WizardRole[] {
  const offered = new Set(roleOptionsFor(canAssignAnyRole).map((o) => o.value as string))
  return WIZARD_ROLES.filter((r) => offered.has(r.value))
}

// ── The role control on Edit access ─────────────────────────────────────────────

export type RoleControl =
  | { kind: 'editable' }
  /** Doctors are made and changed from Specialists, not from a role picker. */
  | { kind: 'specialist-only'; label: string }
  /**
   * A role only an administrator may change; shown as it is, read-only. `why` is said before the
   * usual sentence when the reason is not the role itself (a login with no role that holds access an
   * Administrator gave on purpose).
   */
  | { kind: 'admin-only'; label: string; why?: string }

/** Said for a login with no role that an Administrator gave access of its own. */
export const ELEVATED_NO_ROLE_WHY =
  'An administrator gave this person access of their own, so only an administrator can change their role.'

/**
 * What the System role control shows for someone currently holding `currentRole` (null = none), to
 * a viewer who can (`canAssignAnyRole`) or cannot assign every role. An HR administrator may
 * change only people who hold an everyday role or none; anyone else's role is shown read-only, as
 * the server would refuse the change.
 *
 * `loginRole` is the role the person's LOGIN is judged by (the staff record's `loginRole`), which
 * is what the server judges a role change by: it differs from `currentRole` for a login with no
 * role that an Administrator gave a bundle of its own, or the portal or HR app as an exception
 * (`ELEVATED_NO_ROLE`), and for one Better Auth's own admin column makes an administrator. Such a
 * login is Administrator-only to an HR administrator, whatever its stored role says — offering a
 * role the server would then refuse is how the sheet used to fail.
 */
export function roleControlFor(
  currentRole: string | null | undefined,
  canAssignAnyRole: boolean,
  loginRole?: string | null
): RoleControl {
  const judged = loginRole ?? currentRole ?? null
  if (judged && SPECIALIST_ONLY_ROLES[judged]) {
    return { kind: 'specialist-only', label: SPECIALIST_ONLY_ROLES[judged] }
  }
  if (canAssignAnyRole || !judged || HR_ASSIGNABLE_ROLES.includes(judged)) {
    return { kind: 'editable' }
  }
  if (judged === ELEVATED_NO_ROLE) {
    return { kind: 'admin-only', label: roleLabel(null), why: ELEVATED_NO_ROLE_WHY }
  }
  return {
    kind: 'admin-only',
    label: TEAM_ROLE_OPTIONS.find((o) => o.value === judged)?.label ?? judged,
  }
}

// ── Acting on someone's login: reset password, deactivate, delete ───────────────

/** Why each login action is not offered (the server's own sentence), or null when it is. */
export interface LoginActionRules {
  resetPassword: string | null
  changeStatus: string | null
  changeContact: string | null
  delete: string | null
}

/**
 * Resetting a password, deactivating or reactivating, changing the phone number or e-mail, and
 * deleting a staff record take over or cut off the person's LOGIN, so they follow the sign-out rule
 * (OQ-5a, `canManageLoginOf`): an Administrator may do them to anyone; an HR Administrator only to
 * people whose role they may manage. (The phone number and e-mail are how the person signs in and
 * recovers their password: "Forgot password?" texts a code to the number, sec-1.) `targetRole` is the
 * role the login is judged by (the staff record's `loginRole`; a login with no role that an
 * Administrator gave extras is reported as a role HR may not manage, sec-10). A record with no login
 * has nothing to take over. The server refuses with the same sentences.
 */
export function loginActionRules(
  viewerIsAdministrator: boolean,
  targetRole: string | null | undefined,
  hasLogin: boolean
): LoginActionRules {
  if (!hasLogin || canManageLoginOf(viewerIsAdministrator, targetRole)) {
    return { resetPassword: null, changeStatus: null, changeContact: null, delete: null }
  }
  return {
    resetPassword: LOGIN_ACTION_REFUSALS.resetPassword,
    changeStatus: LOGIN_ACTION_REFUSALS.changeStatus,
    changeContact: LOGIN_ACTION_REFUSALS.changeContact,
    delete: LOGIN_ACTION_REFUSALS.delete,
  }
}

/**
 * Why the phone number and e-mail fields of a staff record's Identity sheet are locked for this
 * viewer (the sentence written beside them), or null when they are open. They follow
 * `loginActionRules`, except that everyone may change their own: nobody takes over a login they
 * already hold. Until the viewer is known (`null`) nothing is locked here — the server still decides,
 * with the same sentence.
 */
export function contactFieldsRule(
  viewer: { isAdministrator: boolean; userId: string | null } | null,
  target: { userId: string | null; loginRole: string | null | undefined }
): string | null {
  if (!viewer) return null
  if (target.userId && target.userId === viewer.userId) return null
  return loginActionRules(viewer.isAdministrator, target.loginRole, !!target.userId).changeContact
}

/**
 * The phone number and e-mail the Identity sheet sends: both as typed (trimmed, blank = none) while
 * they are open, neither while they are locked — so a stored value that fails the screen's own checks
 * cannot stop the rest of the sheet from being saved, and a locked pair is never sent for the server
 * to refuse.
 */
export function contactPayload(
  locked: boolean,
  typed: { email: string; phone: string }
): { email?: string | null; phone?: string | null } {
  if (locked) return {}
  return { email: typed.email.trim() || null, phone: typed.phone.trim() || null }
}

// ── Deactivating, reactivating and deleting a staff record (Task 4.8) ───────────

/** The person looking at the staff list, once their permissions and login are known. */
export interface StaffListViewer {
  /** An Administrator (`isAdmin` from /api/auth/permissions, the server's `isAdminUser`). */
  isAdministrator: boolean
  /** May offboard someone: holds access_management:update, which only an Administrator does. */
  canOffboard: boolean
  /** Their own login. */
  userId: string | null
}

/** A row of the staff list, as far as these rules need it. */
export interface StaffListMember {
  /** The record's login; null when it has none. */
  userId: string | null
  /** The role the login is judged by (the record's `loginRole`). */
  loginRole: string | null | undefined
  isActive: boolean
}

/** Why a row's Deactivate / Reactivate and Delete are not offered (the sentence shown beside them). */
export interface StaffRecordRules {
  changeStatus: string | null
  delete: string | null
}

/** Delete, for someone with a login, offboards them — an Administrator's action (Access Management). */
export const DELETE_NEEDS_ADMINISTRATOR =
  'Only an Administrator can delete someone who has a login. Deactivate them instead.'

/**
 * What the staff list offers for one record. Deactivating suspends the person's login (Task 4.8),
 * so it follows the sign-out rule (`loginActionRules`), and nobody may do it to their own account.
 * Delete, for someone with a login, offboards them (removes the role and app access, suspends the
 * login, archives the record): it needs an Administrator, and never on your own account; a record
 * with no login is simply archived. Until the viewer is known (`null`), nothing is refused here — the
 * server still decides, with the same sentences.
 */
export function staffRecordRules(
  viewer: StaffListViewer | null,
  member: StaffListMember
): StaffRecordRules {
  if (!viewer) return { changeStatus: null, delete: null }
  const hasLogin = !!member.userId
  const own = hasLogin && member.userId === viewer.userId
  const login = loginActionRules(viewer.isAdministrator, member.loginRole, hasLogin)
  // When the role rule already refuses, its sentence stands alone: advice to deactivate instead
  // would point at a button the viewer cannot use either.
  const deleteRefusal =
    hasLogin && !viewer.canOffboard ? (login.delete ?? DELETE_NEEDS_ADMINISTRATOR) : login.delete
  return {
    // Reactivating your own record (should it ever be inactive) is not refused.
    changeStatus: own && member.isActive ? OWN_ACCOUNT_REFUSALS.changeStatus : login.changeStatus,
    delete: own ? OWN_ACCOUNT_REFUSALS.delete : deleteRefusal,
  }
}

export interface StatusChangeConfirmation {
  title: string
  description: string
  confirmLabel: string
  /** Deactivating is destructive (red); reactivating is not. */
  destructive: boolean
}

/** The confirmation before deactivating or reactivating a record: what will happen, in plain words. */
export function statusChangeConfirmation(f: {
  name: string
  activating: boolean
  hasLogin: boolean
}): StatusChangeConfirmation {
  if (f.activating) {
    return {
      title: `Reactivate ${f.name}?`,
      description: f.hasLogin
        ? `${f.name} will be able to sign in again, with the access they had before.`
        : `${f.name}'s record is marked active again. They have no login yet.`,
      confirmLabel: 'Reactivate',
      destructive: false,
    }
  }
  return {
    title: `Deactivate ${f.name}?`,
    description: f.hasLogin
      ? `${f.name} will be signed out everywhere and will not be able to sign in to any app until you reactivate them. Their records are kept.`
      : `${f.name}'s record is marked inactive. They have no login, so there is nothing to sign out. Their records are kept.`,
    confirmLabel: 'Deactivate',
    destructive: true,
  }
}

/**
 * The confirmation before deleting a record. For someone with a login, Delete offboards them, which
 * also removes their role and app access; neither can be undone from the HR app, so it says how to
 * stop their access only for now.
 */
export function deleteConfirmation(f: { name: string; hasLogin: boolean }) {
  return {
    title: `Delete ${f.name}?`,
    description: f.hasLogin
      ? 'Their record is archived and they cannot sign in. Their role and app access are removed too. This cannot be undone from the HR app; to stop their access only for now, deactivate them instead.'
      : 'Their record is archived and they cannot sign in. This cannot be undone from the HR app.',
    confirmLabel: 'Delete staff member',
  }
}

/**
 * What the staff list announces after a deactivation or a reactivation, from what the server says
 * happened to the login (`login`; undefined when it said nothing). A reactivated person whose login
 * stays suspended is told why, in words an HR administrator can act on.
 */
export function statusChangedMessage(f: {
  name: string
  activating: boolean
  login: LoginOutcome | undefined
}): string {
  const { name, login } = f
  if (!f.activating) {
    if (login?.state === 'suspended') {
      return `${name} is deactivated and signed out everywhere. They cannot sign in to any app until you reactivate them.`
    }
    if (login?.state === 'none') {
      return `${name} is deactivated. They have no login, so there was nothing to sign out.`
    }
    return `${name} is deactivated.`
  }
  if (login?.state === 'open') return `${name} is active again and can sign in.`
  if (login?.state === 'none') return `${name} is active again. They have no login yet.`
  if (login?.state === 'suspended') {
    // One copy of the sentence for both apps (the portal says it after reactivating a specialist).
    return stillCannotSignIn({ name, reactivating: 'staff-record', heldBy: login.heldBy })
  }
  return `${name} is active again.`
}

/** What the staff list announces after a delete. */
export function deletedMessage(name: string): string {
  return `${name} is deleted. Their record is archived and they cannot sign in.`
}

// ── A password an HR screen sets for someone else ───────────────────────────────

/**
 * Add Staff and Edit access trim what is typed before sending it, and the server checks that text
 * with the one password rule (P1-16), told the login's e-mail. So the screens judge the trimmed
 * text the same way, with the e-mail when they have it (Edit access does not; the server checks
 * that part and its sentence is shown). The rule's sentence, or null when it can be sent.
 */
export function passwordToSetProblem(typed: string, email?: string | null): string | null {
  const policy = checkPasswordPolicy(typed.trim(), email?.trim() || null)
  return policy.ok ? null : (policy.error ?? 'Choose a different password.')
}

// ── Approving a self-registration ───────────────────────────────────────────────

export interface ApprovalAccessInput {
  /** The chosen role id, or 'none' for "assign later". */
  role: string
  /** The e-mail the registrant gave, possibly empty. */
  registrantEmail: string
  initialPassword: string
}

/**
 * Portal and HR sign in with an e-mail and a password; the Team app is a phone number and an SMS
 * code. A role that signs in with a password therefore needs the registrant's e-mail and a first
 * password from the reviewer, which the person must replace at first sign-in. Without both they
 * would hold a role they cannot use until an admin reset their password (D16, F49).
 *
 * The first password is checked as the server checks it: the one password rule (P1-16), told the
 * registrant's e-mail. `passwordError` is the rule's sentence, or null when it passes.
 */
export function approvalAccess(input: ApprovalAccessInput) {
  const needsPassword = roleSignsInWithPassword(input.role === 'none' ? null : input.role)
  const missingEmail = needsPassword && !input.registrantEmail.trim()
  const policy = needsPassword
    ? checkPasswordPolicy(input.initialPassword, input.registrantEmail.trim())
    : null
  const passwordError =
    policy && !policy.ok ? (policy.error ?? 'Choose a different password.') : null
  return {
    needsPassword,
    missingEmail,
    passwordError,
    canApprove: !missingEmail && passwordError === null,
    passwordToSend: needsPassword ? input.initialPassword : undefined,
  }
}

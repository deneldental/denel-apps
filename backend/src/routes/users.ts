import {
  canDelegateRoleChange,
  canManageLoginOf,
  LOGIN_ACTION_REFUSALS,
  OWN_ACCOUNT_REFUSALS,
  ROLE_DELEGATION_REFUSAL,
} from '@denel/rbac'
import { eq } from 'drizzle-orm'
import { type Context, Hono } from 'hono'
import { getDb } from '../db'
import { account, user as userSchema, userScopes } from '../db/schema'
import { setUserPassword } from '../lib/account-sessions'
import { createAuditLog } from '../lib/audit'
import { logError } from '../lib/logger'
import { changesContact, resolveLoginRole } from '../lib/login-guard'
import { ACTIONS, MODULES } from '../lib/modules'
import { normalizeEmail } from '../lib/normalize-email'
import { hashPassword } from '../lib/password'
import { requirePasswordChange } from '../lib/password-change'
import { checkPasswordPolicy } from '../lib/password-policy'
import { isUniqueViolation } from '../lib/pg-errors'
import { checkPermission, getCurrentUser, isAdminUser } from '../lib/rbac'
import { denyUnless } from '../lib/route-access'
import type { HonoEnv } from '../lib/types'

const usersApp = new Hono<HonoEnv>()

// ─── Who may do what here (sec-9, fix batch S1) ──────────────────────────────
//
// This route is a second door onto people: a role, an e-mail, a phone number and a password can be
// set for anyone, and a login deleted. It follows the same rules as the staff, specialist and
// access-management routes (lib/login-guard.ts, @denel/rbac):
//
//   PATCH   the Edit dialog in the reports app (Settings → Users) calls it, so it stays open to
//           whoever holds `users:update`, under the shared rules: a role changes only as
//           `canDelegateRoleChange` allows, never to `doctor` (that needs a specialist record) and
//           never your own; a password, e-mail address, phone number or name changes only for a login
//           the caller may manage (`canManageLoginOf`; your own is always yours to edit); and the
//           password rule is checked before any field is saved.
//   POST, PUT scopes, DELETE
//           no screen calls them (the portal's copies of these actions are never imported, and the
//           reports app's Add dialog is never rendered), so they are the Administrator's alone — and
//           nobody deletes their own login or edits their own app access here.

/** What a route nothing calls, and only an Administrator may, answers (403 `ADMINISTRATOR_ONLY`). */
const ADMINISTRATOR_ONLY = {
  create: 'Only an Administrator can create a login here.',
  scopes: "Only an Administrator can change someone's app access.",
  delete: 'Only an Administrator can delete a login.',
} as const

/** `doctor` is not a role anyone is given from a screen that cannot make the specialist record. */
const DOCTOR_ROLE_REFUSAL =
  "A doctor's role can't be given here: it needs a linked specialist record, created from Portal → Specialists → Add specialist."

/** The JSON object the request carries, or null when it is not one. */
async function readBody(c: Context<HonoEnv>): Promise<Record<string, unknown> | null> {
  const body: unknown = await c.req.json().catch(() => null)
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null
}

usersApp.get('/', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const data = await db.query.user.findMany({ with: { role: true } })
    return c.json({ success: true, data })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

usersApp.get('/roles', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)
  const denied = await denyUnless(c, currentUser.id, {
    apps: ['portal'],
    anyOf: [[MODULES.USERS, ACTIONS.READ]],
  })
  if (denied) return denied

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const data = await db.query.roles.findMany()
    return c.json({ success: true, data })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

usersApp.get('/:id', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  const targetUserId = c.req.param('id')

  // Allow fetching self, otherwise require READ permission
  if (
    currentUser.id !== targetUserId &&
    !(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.READ as string))
  ) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  try {
    const db = getDb(process.env.DATABASE_URL!)
    const data = await db.query.user.findFirst({
      where: eq(userSchema.id, targetUserId),
      with: { role: true },
    })
    if (!data) return c.json({ error: 'User not found' }, 404)
    return c.json({ success: true, data })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

usersApp.patch('/:id', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (
    !(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.UPDATE as string))
  )
    return c.json({ error: 'Unauthorized' }, 403)

  const targetUserId = c.req.param('id')
  const body = await readBody(c)
  if (!body) return c.json({ error: 'Invalid request body' }, 400)
  const db = getDb(process.env.DATABASE_URL!)

  try {
    for (const field of ['name', 'phone', 'roleId', 'email', 'password']) {
      const value = body[field]
      if (value !== undefined && value !== null && typeof value !== 'string') {
        return c.json({ error: `${field} must be text` }, 400)
      }
    }

    // What the request asks to set. A blank value means "leave it as it is" (the Edit dialog sends
    // blanks for what it was not asked to change).
    const asked: { name?: string; phone?: string; roleId?: string; email?: string } = {}
    if (typeof body.name === 'string' && body.name.trim()) asked.name = body.name.trim()
    if (typeof body.phone === 'string' && body.phone.trim()) asked.phone = body.phone.trim()
    if (typeof body.roleId === 'string' && body.roleId.trim()) asked.roleId = body.roleId.trim()
    if (typeof body.email === 'string' && body.email.trim().length > 0) {
      const email = normalizeEmail(body.email)
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return c.json({ error: 'Invalid email format', code: 'INVALID_EMAIL' }, 400)
      }
      asked.email = email
    }
    const password = typeof body.password === 'string' && body.password ? body.password : null

    const targetUser = await db.query.user.findFirst({
      where: eq(userSchema.id, targetUserId),
    })
    if (!targetUser) return c.json({ error: 'User not found' }, 404)

    const isSelf = targetUser.id === currentUser.id
    const callerIsAdministrator = isAdminUser(currentUser)
    const currentRole = targetUser.roleId ?? null

    // What the request would CHANGE. A value sent back as it already is, in another spelling or
    // not, is no change.
    const roleChanged = asked.roleId !== undefined && asked.roleId !== currentRole
    const contactChanged = changesContact(
      {
        ...(asked.phone !== undefined ? { phone: asked.phone } : {}),
        ...(asked.email !== undefined ? { email: asked.email } : {}),
      },
      targetUser
    )
    const nameChanged = asked.name !== undefined && asked.name !== targetUser.name

    // Nobody gives themself a role here: an Administrator who needs to leave the role goes through
    // Access Management, which keeps one Administrator in place.
    if (roleChanged && isSelf) {
      return c.json({ error: OWN_ACCOUNT_REFUSALS.changeRole, code: 'OWN_ACCOUNT' }, 400)
    }
    // And nobody gives `doctor`: it is made by Add specialist, with the record the schedule reads.
    if (roleChanged && asked.roleId === 'doctor') {
      return c.json({ error: DOCTOR_ROLE_REFUSAL, code: 'ROLE_NEEDS_SPECIALIST' }, 400)
    }

    // Whose login a caller who is not an Administrator may change at all: the people whose role
    // they may manage, and always their own. Each change speaks its own sentence.
    if (
      !callerIsAdministrator &&
      !isSelf &&
      (nameChanged || contactChanged || roleChanged || password !== null)
    ) {
      const targetRole = await resolveLoginRole(db, {
        id: targetUser.id,
        roleId: targetUser.roleId,
        role: targetUser.role,
      })
      if (!canManageLoginOf(false, targetRole)) {
        if (contactChanged) {
          return c.json(
            { error: LOGIN_ACTION_REFUSALS.changeContact, code: 'ADMINISTRATOR_ONLY' },
            403
          )
        }
        if (password !== null) {
          return c.json(
            { error: LOGIN_ACTION_REFUSALS.resetPassword, code: 'ADMINISTRATOR_ONLY' },
            403
          )
        }
        if (roleChanged) {
          return c.json(
            { error: ROLE_DELEGATION_REFUSAL, code: 'ROLE_REQUIRES_ADMINISTRATOR' },
            403
          )
        }
        return c.json({ error: LOGIN_ACTION_REFUSALS.editLogin, code: 'ADMINISTRATOR_ONLY' }, 403)
      }
    }

    // Which role a caller who is not an Administrator may give: the everyday ones, and only to
    // people who hold one of them or none (a login Better Auth makes an administrator holds none
    // of those, whatever its RBAC role says).
    if (
      roleChanged &&
      !callerIsAdministrator &&
      (targetUser.role === 'admin' || !canDelegateRoleChange(currentRole, asked.roleId))
    ) {
      return c.json({ error: ROLE_DELEGATION_REFUSAL, code: 'ROLE_REQUIRES_ADMINISTRATOR' }, 403)
    }

    // L9 — the password rule, told the address the account will have, BEFORE anything is saved.
    // Better Auth's own minimum is the only thing that applied on this path once, so an admin could
    // set a password the staff-facing routes would have rejected; and the other fields used to be
    // saved before a weak password was refused.
    if (password !== null) {
      const policy = checkPasswordPolicy(password, asked.email ?? targetUser.email)
      if (!policy.ok) return c.json({ error: policy.error }, 400)
    }

    // Only what really changes is written. An e-mail or a phone number sent in another spelling of
    // the stored one is written as sent (an address is stored lower-cased, F21).
    const updates: { name?: string; phone?: string; roleId?: string; email?: string } = {}
    if (nameChanged) updates.name = asked.name
    if (asked.phone !== undefined && asked.phone !== targetUser.phone) updates.phone = asked.phone
    if (asked.email !== undefined && asked.email !== targetUser.email) updates.email = asked.email
    if (roleChanged) updates.roleId = asked.roleId

    if (Object.keys(updates).length > 0) {
      await db.update(userSchema).set(updates).where(eq(userSchema.id, targetUserId))
    }

    if (password !== null) {
      // Written and revoked as one operation by our own helper. This used to call Better Auth's
      // `auth.api.setUserPassword({ body })` with no headers, and that endpoint requires an admin
      // SESSION, so every attempt threw UNAUTHORIZED and answered 500 "Failed" (F44) — after the
      // other fields had already been saved.
      await setUserPassword(db, targetUserId, password)
      // The admin chose it, so the person must replace it (F20) — unless the admin is setting their
      // own, which is just a password change.
      if (!isSelf) await requirePasswordChange(db, targetUserId)
    }

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: currentUser.id,
      action: 'update',
      module: 'users',
      entityId: targetUserId,
      entityName: targetUser.name || targetUser.email || 'User',
      changes: body,
    })

    // Re-fetch and return the post-update row so the caller can compare what
    // they sent vs what actually persisted. Closes a class of "I clicked save
    // but the value didn't change" debugging questions.
    const after = await db.query.user.findFirst({
      where: eq(userSchema.id, targetUserId),
      columns: { id: true, name: true, email: true, phone: true, roleId: true },
    })
    return c.json({
      success: true,
      data: after,
      updatedFields: Object.keys(updates),
    })
  } catch (error: unknown) {
    // The address is another login's (`user_email_unique`): a sentence, not "Failed" (R1-4).
    if (isUniqueViolation(error, 'user_email_unique')) {
      return c.json({ error: 'Another account already uses this email.', code: 'EMAIL_TAKEN' }, 409)
    }
    logError(error, { context: '[users] update', userId: targetUserId })
    return c.json({ error: 'Failed' }, 500)
  }
})

usersApp.post('/', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (
    !(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.CREATE as string))
  )
    return c.json({ error: 'Unauthorized' }, 403)

  if (!isAdminUser(currentUser)) {
    return c.json({ error: ADMINISTRATOR_ONLY.create, code: 'ADMINISTRATOR_ONLY' }, 403)
  }

  const body = await readBody(c)
  if (!body) return c.json({ error: 'Invalid request body' }, 400)
  const db = getDb(process.env.DATABASE_URL!)

  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : ''
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const password = typeof body.password === 'string' ? body.password : ''
  const phone = typeof body.phone === 'string' && body.phone.trim() ? body.phone.trim() : null
  const roleId = typeof body.roleId === 'string' && body.roleId.trim() ? body.roleId.trim() : null
  if (!email || !name || !password) {
    return c.json({ error: 'email, name and password are required' }, 400)
  }
  if (roleId === 'doctor') {
    return c.json({ error: DOCTOR_ROLE_REFUSAL, code: 'ROLE_NEEDS_SPECIALIST' }, 400)
  }

  const policy = checkPasswordPolicy(password, email)
  if (!policy.ok) return c.json({ error: policy.error }, 400)

  try {
    const existing = await db.query.user.findFirst({ where: eq(userSchema.email, email) })
    if (existing) return c.json({ error: 'A user with that email already exists' }, 409)

    // Provisioned directly rather than through `auth.api.signUpEmail`.
    //
    // That call used to be how this worked, and it has been dead since
    // `disableSignUp: true` was set: Better Auth checks the flag INSIDE the
    // endpoint handler, with no exemption for a server-side caller
    // (`dist/api/routes/sign-up.mjs` — the very first statement throws
    // EMAIL_PASSWORD_SIGN_UP_DISABLED). So the fix that correctly closed public
    // registration also silently broke the only supported way to create a
    // staff account, and this route answered 500 for every attempt.
    //
    // The authorisation for this is the USERS:CREATE check above, not a Better
    // Auth session role — so it does not go through the admin plugin's
    // `/admin/create-user` either, which gates on `user.role` and would tie
    // staff provisioning back to the column L11 just removed from every
    // decision. The password goes through `hashPassword` (argon2id), which is
    // the same function the kernel is configured to use.
    const now = new Date()
    const userId = crypto.randomUUID()
    await db.transaction(async (tx) => {
      await tx.insert(userSchema).values({
        id: userId,
        name,
        email,
        phone,
        roleId,
        emailVerified: true,
        // The admin chose this password: the person replaces it first (F20).
        mustChangePassword: true,
        createdAt: now,
        updatedAt: now,
      })
      await tx.insert(account).values({
        id: crypto.randomUUID(),
        accountId: userId,
        providerId: 'credential',
        userId,
        password: await hashPassword(password),
        createdAt: now,
        updatedAt: now,
      })
    })

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: currentUser.id,
      action: 'create',
      module: 'users',
      entityId: userId,
      entityName: name || email,
      changes: { email, name, phone, roleId },
    })

    return c.json({ success: true, id: userId })
  } catch (error: unknown) {
    logError(error, { context: '[users] Failed to create user' })
    return c.json({ error: 'Failed' }, 500)
  }
})

// ─── User scope overrides ─────────────────────────────────────────────────────
// GET  /api/users/:id/scopes  — return effective scopes for a user
usersApp.get('/:id/scopes', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const targetUserId = c.req.param('id')
  const db = getDb(process.env.DATABASE_URL!)

  try {
    const rows = await db.query.userScopes.findMany({
      where: eq(userScopes.userId, targetUserId),
    })
    return c.json({ success: true, data: rows })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

// PUT /api/users/:id/scopes  — set user-level scope overrides
// Body: { scopes: ['portal', 'pwa'] }  — replaces ALL scope overrides for this user
usersApp.put('/:id/scopes', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (
    !(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.UPDATE as string))
  )
    return c.json({ error: 'Unauthorized' }, 403)

  // It replaces every exception a person has, offboarding's revocations included, and grants the
  // portal: an Administrator's decision, and never about your own access.
  if (!isAdminUser(currentUser)) {
    return c.json({ error: ADMINISTRATOR_ONLY.scopes, code: 'ADMINISTRATOR_ONLY' }, 403)
  }
  const targetUserId = c.req.param('id')
  if (targetUserId === currentUser.id) {
    return c.json({ error: OWN_ACCOUNT_REFUSALS.changeAccess, code: 'OWN_ACCOUNT' }, 400)
  }

  const body = await readBody(c)
  if (!body) return c.json({ error: 'Invalid request body' }, 400)
  const db = getDb(process.env.DATABASE_URL!)

  const validScopes = ['portal', 'pwa']
  const requestedScopes = (body.scopes ?? []) as string[]

  if (!Array.isArray(requestedScopes) || requestedScopes.some((s) => !validScopes.includes(s))) {
    return c.json({ error: 'scopes must be an array of: portal | pwa' }, 400)
  }

  try {
    const targetUser = await db.query.user.findFirst({ where: eq(userSchema.id, targetUserId) })
    if (!targetUser) return c.json({ error: 'User not found' }, 404)

    // Delete existing scope overrides and re-insert
    await db.delete(userScopes).where(eq(userScopes.userId, targetUserId))

    if (requestedScopes.length > 0) {
      await db.insert(userScopes).values(
        requestedScopes.map((scope) => ({
          userId: targetUserId,
          interfaceScope: scope,
          granted: true,
          grantedById: currentUser.id,
        }))
      )
    }

    await createAuditLog(db, {
      userId: currentUser.id,
      action: 'update',
      module: 'users',
      entityId: targetUserId,
      entityName: targetUser.name || targetUser.email || 'User',
      changes: { scopes: requestedScopes },
    })

    return c.json({ success: true })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

usersApp.delete('/:id', async (c) => {
  const currentUser = await getCurrentUser(c)
  if (!currentUser) return c.json({ error: 'Not authenticated' }, 401)

  if (
    !(await checkPermission(c, currentUser.id, MODULES.USERS as string, ACTIONS.DELETE as string))
  )
    return c.json({ error: 'Unauthorized' }, 403)

  // A hard delete of a login: an Administrator's, and never your own — the only Administrator could
  // erase themself with nobody left to undo it.
  if (!isAdminUser(currentUser)) {
    return c.json({ error: ADMINISTRATOR_ONLY.delete, code: 'ADMINISTRATOR_ONLY' }, 403)
  }
  const targetUserId = c.req.param('id')
  if (targetUserId === currentUser.id) {
    return c.json({ error: OWN_ACCOUNT_REFUSALS.delete, code: 'OWN_ACCOUNT' }, 400)
  }
  const db = getDb(process.env.DATABASE_URL!)

  try {
    const targetUser = await db.query.user.findFirst({
      where: eq(userSchema.id, targetUserId),
    })

    await db.delete(userSchema).where(eq(userSchema.id, targetUserId))

    c.set('skipAudit', true)
    await createAuditLog(db, {
      userId: currentUser.id,
      action: 'delete',
      module: 'users',
      entityId: targetUserId,
      entityName: targetUser?.name || targetUser?.email || 'User',
    })

    return c.json({ success: true })
  } catch (_error: unknown) {
    return c.json({ error: 'Failed' }, 500)
  }
})

export { usersApp }

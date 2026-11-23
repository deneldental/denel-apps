import {
  bracedList,
  FREE_FORM_PLACEHOLDERS,
  placeholdersIn,
  SMS_TEMPLATE_REGISTRY,
  unsupportedPlaceholders,
} from '@denel/utils'
import { and, asc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { env } from '../config/env'
import { getDb } from '../db'
import { appointmentTypeReminders, reminderTemplates } from '../db/schema'
import { ACTIONS, MODULES } from '../lib/modules'
import { checkPermission, isAdmin } from '../lib/rbac'
import { itOrThem, seenAsTyped } from '../lib/sms-details-copy'
import type { HonoEnv } from '../lib/types'
import { verifySession } from '../rbac/middleware/verifySession'

const reminderTemplatesApp = new Hono<HonoEnv>()

/** Keys of the texts the system sends itself: each one's sender, so its placeholders, is known. */
const SYSTEM_TEMPLATE_KEYS: ReadonlySet<string> = new Set(Object.keys(SMS_TEMPLATE_REGISTRY))

/**
 * The longest text a template may hold — the CRM editor's limit. Checked before the text is read
 * for placeholders, so no request can make that work long (review I1: a megabyte of distinct
 * `{a1}{a2}…` used to block the server for minutes).
 */
const MAX_TEMPLATE_LENGTH = 1000
const TOO_LONG = `The message is too long: at most ${MAX_TEMPLATE_LENGTH} characters.`

const FREE_FORM_LIST = bracedList(FREE_FORM_PLACEHOLDERS.map((p) => p.token))
const ANOTHER_TEMPLATE = 'choose another template for that stage in Scheduling → Reminders'

/**
 * Why a new text cannot be saved, as one sentence, or null when its senders can fill it
 * (walk P1-12 / P1-13 / P1-33). A detail a sender cannot fill reaches the patient as typed. A keyed
 * template is sent by its key's own sender; a template a reminder stage uses — active or not, it
 * can be switched back on — is also sent by the stage, which fills only the free-form set. This
 * PATCH and the stage save (PUT /api/appointment-type-reminders) hold the rule on the server; the
 * screens check it too, but only to say so sooner.
 *
 * The sentence is shown as it is, so it says "details" and "typed out as it is" (UX-19), never the
 * names the code uses for them (lib/sms-details-copy.ts).
 */
function unfillableRefusal(key: string | null, usedByStage: boolean, text: string): string | null {
  const keyed = !!key && SYSTEM_TEMPLATE_KEYS.has(key)
  const byKey = new Set(keyed ? unsupportedPlaceholders(key, text) : [])
  const byStage = new Set(usedByStage ? unsupportedPlaceholders(null, text) : [])
  // Each once, as typed, in the order the text uses them.
  const names = placeholdersIn(text).filter((n) => byKey.has(n) || byStage.has(n))
  if (names.length === 0) return null
  if (byStage.size === 0) {
    return `This message cannot fill ${bracedList(names)}, so the patient would see ${seenAsTyped(names)}; remove ${itOrThem(names)}, or use only the details this message can fill.`
  }
  // What the template's own sender fills (the confirmation link's {doctor}, {url}) must not be
  // removed — the manual "Send confirmation" needs it: the stage needs another template instead.
  const needed = new Set(keyed ? names.filter((n) => byStage.has(n) && !byKey.has(n)) : [])
  const removable = names.filter((n) => !needed.has(n))
  const remedy =
    removable.length === 0
      ? ANOTHER_TEMPLATE
      : needed.size === 0
        ? `remove ${itOrThem(removable)}, or ${ANOTHER_TEMPLATE}`
        : `${ANOTHER_TEMPLATE}, and remove ${bracedList(removable)}`
  return `A reminder stage (active or not) uses this template, and a reminder fills only ${FREE_FORM_LIST}, so the patient would see ${seenAsTyped(names)} — ${remedy}.`
}

// GET /api/reminder-templates — all active and non-admin-only (or all for admin)
//
// This is the single source for every template list in the portal — the CRM
// manager page AND the scheduling/reminder picker — so filtering `adminOnly`
// here hides a flagged template everywhere at once.
reminderTemplatesApp.get('/', verifySession(), async (c) => {
  const { user } = c.var
  const db = getDb(env.DATABASE_URL)
  try {
    const admin = await isAdmin(c, user.id)
    const rows = admin
      ? await db.select().from(reminderTemplates).orderBy(asc(reminderTemplates.name))
      : await db
          .select()
          .from(reminderTemplates)
          .where(and(eq(reminderTemplates.isActive, true), eq(reminderTemplates.adminOnly, false)))
          .orderBy(asc(reminderTemplates.name))
    return c.json({ success: true, data: rows })
  } catch (_err: unknown) {
    return c.json({ error: 'Failed to fetch templates' }, 500)
  }
})

// POST /api/reminder-templates — create (messaging:create)
reminderTemplatesApp.post('/', verifySession(), async (c) => {
  const { user } = c.var
  const db = getDb(env.DATABASE_URL)
  try {
    if (!(await checkPermission(c, user.id, MODULES.MESSAGING, ACTIONS.CREATE)))
      return c.json({ error: 'Unauthorized' }, 403)

    const body = await c.req.json()
    if (!body.name?.trim() || !body.messageTemplate?.trim()) {
      return c.json({ error: 'name and messageTemplate are required' }, 400)
    }
    if (body.messageTemplate.trim().length > MAX_TEMPLATE_LENGTH) {
      return c.json({ error: TOO_LONG }, 400)
    }

    const [created] = await db
      .insert(reminderTemplates)
      .values({
        name: body.name.trim(),
        messageTemplate: body.messageTemplate.trim(),
        adminOnly: body.adminOnly === true,
        createdById: user.id,
      })
      .returning()

    return c.json({ success: true, data: created }, 201)
  } catch (_err: unknown) {
    return c.json({ error: 'Failed to create template' }, 500)
  }
})

// PATCH /api/reminder-templates/:id — update (messaging:update)
reminderTemplatesApp.patch('/:id', verifySession(), async (c) => {
  const { user } = c.var
  const { id } = c.req.param()
  const db = getDb(env.DATABASE_URL)
  try {
    if (!(await checkPermission(c, user.id, MODULES.MESSAGING, ACTIONS.UPDATE)))
      return c.json({ error: 'Unauthorized' }, 403)

    const body = await c.req.json()
    const updates: Partial<typeof reminderTemplates.$inferInsert> = { updatedAt: new Date() }
    if (body.name !== undefined) updates.name = body.name.trim()
    if (body.messageTemplate !== undefined) updates.messageTemplate = body.messageTemplate.trim()
    if (
      typeof updates.messageTemplate === 'string' &&
      updates.messageTemplate.length > MAX_TEMPLATE_LENGTH
    ) {
      return c.json({ error: TOO_LONG }, 400)
    }

    if (body.isActive !== undefined) updates.isActive = body.isActive
    if (body.adminOnly !== undefined) updates.adminOnly = body.adminOnly === true

    // A new text must be one its senders can fill. Only a changed text is checked: a rename, an
    // on/off switch, or a stored text sent back as it is (the walk's 24-hour stage uses the
    // confirmation-link text) is never refused.
    //
    // The template's row is locked first and the stage check and the write happen under that lock,
    // in one transaction (audit 2, L2-12(b)): "does a stage use this template?" used to be asked in
    // one statement and the text written in another, while the stage save validated in a third, so a
    // stage bound to the template in between ended up on a text it cannot fill. The stage save locks
    // the same row (stageTemplateRefusal) before it checks the text.
    const outcome = await db.transaction(async (tx) => {
      if (typeof updates.messageTemplate === 'string') {
        const [stored] = await tx
          .select({
            key: reminderTemplates.key,
            messageTemplate: reminderTemplates.messageTemplate,
          })
          .from(reminderTemplates)
          .where(eq(reminderTemplates.id, id))
          .limit(1)
          .for('update')
        if (!stored) return { kind: 'missing' as const }
        if (updates.messageTemplate !== stored.messageTemplate.trim()) {
          const [stage] = await tx
            .select({ id: appointmentTypeReminders.id })
            .from(appointmentTypeReminders)
            .where(eq(appointmentTypeReminders.templateId, id))
            .limit(1)
          const refusal = unfillableRefusal(stored.key, !!stage, updates.messageTemplate)
          if (refusal) return { kind: 'refused' as const, error: refusal }
        }
      }

      const [updated] = await tx
        .update(reminderTemplates)
        .set(updates)
        .where(eq(reminderTemplates.id, id))
        .returning()
      return updated ? { kind: 'updated' as const, updated } : { kind: 'missing' as const }
    })

    if (outcome.kind === 'refused') return c.json({ error: outcome.error }, 400)
    if (outcome.kind === 'missing') return c.json({ error: 'Template not found' }, 404)
    return c.json({ success: true, data: outcome.updated })
  } catch (_err: unknown) {
    return c.json({ error: 'Failed to update template' }, 500)
  }
})

/** What DELETE answers (and the portal shows as it is) for a template a reminder stage uses. */
const TEMPLATE_IN_USE =
  'A reminder stage uses this template. Choose another template for that stage first.'

// DELETE /api/reminder-templates/:id — hard delete (messaging:delete)
reminderTemplatesApp.delete('/:id', verifySession(), async (c) => {
  const { user } = c.var
  const { id } = c.req.param()
  const db = getDb(env.DATABASE_URL)
  try {
    if (!(await checkPermission(c, user.id, MODULES.MESSAGING, ACTIONS.DELETE)))
      return c.json({ error: 'Unauthorized' }, 403)

    // The template's row is locked first and the questions and the delete happen under that lock, in
    // one transaction — the PATCH's pattern, and the stage save locks the same row before it binds a
    // stage to it (UX-17, batch B2 phase 2). A reminder stage's reference to its template has no
    // ON DELETE rule, so the database refused this delete and the screen read "Failed to delete
    // template"; and a stage saved between an unlocked question and the delete would have been
    // refused by the database the same way.
    const outcome = await db.transaction(async (tx) => {
      const [stored] = await tx
        .select({ key: reminderTemplates.key })
        .from(reminderTemplates)
        .where(eq(reminderTemplates.id, id))
        .limit(1)
        .for('update')
      // Nothing there: nothing to delete (a second click, or two administrators at once).
      if (!stored) return { kind: 'gone' as const }

      // System templates (with a stable `key`, e.g. lab_status:*) are wired into
      // backend events — deleting one silently breaks that SMS. Block it; admins
      // can still edit the message or deactivate it.
      if (stored.key) return { kind: 'system' as const }

      // Active or not: a stage that is switched off can be switched back on.
      const [stage] = await tx
        .select({ id: appointmentTypeReminders.id })
        .from(appointmentTypeReminders)
        .where(eq(appointmentTypeReminders.templateId, id))
        .limit(1)
      if (stage) return { kind: 'in-use' as const }

      await tx.delete(reminderTemplates).where(eq(reminderTemplates.id, id))
      return { kind: 'deleted' as const }
    })

    if (outcome.kind === 'system') {
      return c.json(
        {
          error:
            'This is a system template used by automated messaging. Edit it instead of deleting.',
        },
        400
      )
    }
    if (outcome.kind === 'in-use') {
      return c.json({ error: TEMPLATE_IN_USE, code: 'TEMPLATE_IN_USE' }, 409)
    }
    return c.json({ success: true })
  } catch (_err: unknown) {
    return c.json({ error: 'Failed to delete template' }, 500)
  }
})

export { reminderTemplatesApp }

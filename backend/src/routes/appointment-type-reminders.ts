import { bracedList, FREE_FORM_PLACEHOLDERS, unsupportedPlaceholders } from '@denel/utils'
import { asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { env } from '../config/env'
import { getDb } from '../db'
import { appointmentTypeReminders, reminderTemplates } from '../db/schema'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES } from '../lib/modules'
import { isUniqueViolation } from '../lib/pg-errors'
import { checkPermission, getCurrentUser } from '../lib/rbac'
import { parseStages, planStageChanges, type Stage } from '../lib/reminder-stages'
import { seenAsTyped } from '../lib/sms-details-copy'
import type { HonoEnv } from '../lib/types'

const appointmentTypeRemindersApp = new Hono<HonoEnv>()
const MODULE = MODULES.APPOINTMENTS // Tie this to scheduling/appointments module permissions

/** `default` (the reminders every type falls back to) or the id of an appointment type. */
const TYPE_PARAM = /^(default|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i

// GET /api/appointment-type-reminders/:appointmentTypeId
appointmentTypeRemindersApp.get('/:appointmentTypeId', async (c) => {
  try {
    const user = await getCurrentUser(c)
    if (!user) return c.json({ error: 'Not authenticated' }, 401)

    if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.READ as string))) {
      return c.json({ error: 'Unauthorized' }, 403)
    }

    const appointmentTypeId = c.req.param('appointmentTypeId')
    // The column is a uuid: anything else used to reach the database and come back as a 500.
    if (!TYPE_PARAM.test(appointmentTypeId)) {
      return c.json({ error: 'Invalid appointment type id' }, 400)
    }
    const db = getDb(env.DATABASE_URL)

    const condition =
      appointmentTypeId === 'default'
        ? isNull(appointmentTypeReminders.appointmentTypeId)
        : eq(appointmentTypeReminders.appointmentTypeId, appointmentTypeId)

    const reminders = await db.query.appointmentTypeReminders.findMany({
      where: condition,
      with: {
        template: true,
      },
    })

    return c.json({ success: true, data: reminders })
  } catch (error: unknown) {
    // The detail goes to the log. The browser used to be sent the database's own message and the
    // server's stack trace (file paths and line numbers) with every failure.
    logError(error, { route: 'appointment-type-reminders.get', userId: 'unknown' })
    return c.json({ error: 'Failed to fetch appointment type reminders' }, 500)
  }
})

const FREE_FORM_LIST = bracedList(FREE_FORM_PLACEHOLDERS.map((p) => p.token))

type SubmittedStage = { triggerType: string; offsetHours?: number | null; templateId: string }

function stageName(stage: SubmittedStage): string {
  return stage.triggerType === 'on_booking'
    ? 'The on-booking stage'
    : `The stage ${stage.offsetHours ?? 0} hours before the appointment`
}

/**
 * Why these stages cannot be saved, as one sentence, or null (Task 4.4 fix round 2, review I2;
 * walk P1-33). A stage — before the appointment or on booking — fills only the free-form
 * placeholders, so a template whose text needs more ({doctor}, {url}, {amount}…) would reach every
 * patient with its braces. The templates are read in one query; an unknown one is refused too (it
 * used to fail as a foreign-key error). PATCH /api/reminder-templates/:id holds the same rule for a
 * template's text once a stage uses it.
 *
 * It runs inside the save's transaction, and the templates it reads are LOCKED (`FOR UPDATE`, in id
 * order) until that transaction ends (audit 2, L2-12(b)). PATCH /api/reminder-templates/:id decides
 * "does a stage use this template?" and writes the new text under the same row lock, so a stage
 * saved between that check and that write can no longer end up on a text it cannot fill; and two
 * saves that share templates take them in one order, so they cannot wait for each other.
 */
async function stageTemplateRefusal(
  db: Pick<ReturnType<typeof getDb>, 'select'>,
  appointmentTypeId: string | null,
  stages: readonly SubmittedStage[]
): Promise<string | null> {
  const ids = [...new Set(stages.map((s) => s.templateId))]
  const rows = await db
    .select({
      id: reminderTemplates.id,
      name: reminderTemplates.name,
      messageTemplate: reminderTemplates.messageTemplate,
    })
    .from(reminderTemplates)
    .where(inArray(reminderTemplates.id, ids))
    .orderBy(asc(reminderTemplates.id))
    .for('update')
  const templates = new Map(rows.map((t) => [t.id, t]))
  if (ids.some((id) => !templates.has(id))) {
    return 'A reminder stage names a template that does not exist; choose one from the list.'
  }

  const unsafe = stages.filter(
    (s) => unsupportedPlaceholders(null, templates.get(s.templateId)?.messageTemplate ?? '').length
  )
  if (unsafe.length === 0) return null

  // A stage IDENTICAL to one already stored (same type, trigger, hours and template) is not
  // refused: the screen re-sends every stage of the type on each save, and a legacy stage on such a
  // template (the walk's 24-hour stage on the confirmation link) must not lock it out. The screen
  // flags that stage; only a new or changed binding is refused here.
  const stored = await db
    .select({
      triggerType: appointmentTypeReminders.triggerType,
      offsetHours: appointmentTypeReminders.offsetHours,
      templateId: appointmentTypeReminders.templateId,
    })
    .from(appointmentTypeReminders)
    .where(
      appointmentTypeId === null
        ? isNull(appointmentTypeReminders.appointmentTypeId)
        : eq(appointmentTypeReminders.appointmentTypeId, appointmentTypeId)
    )
  const same = (a: SubmittedStage, b: SubmittedStage) =>
    a.triggerType === b.triggerType &&
    (a.offsetHours ?? null) === (b.offsetHours ?? null) &&
    a.templateId === b.templateId
  const refused = unsafe.find((s) => !stored.some((kept) => same(s, kept)))
  if (!refused) return null

  const template = templates.get(refused.templateId)
  const names = unsupportedPlaceholders(null, template?.messageTemplate ?? '')
  return `${stageName(refused)} cannot use "${template?.name}": a reminder fills only ${FREE_FORM_LIST}, so the patient would see ${seenAsTyped(names)} — choose another template for that stage.`
}

// PUT /api/appointment-type-reminders/:appointmentTypeId
//
// The list sent is the list the type ends up with, but it is WRITTEN BY DIFFERENCE under one lock
// per type (audit 2, L2-7):
//   - parseStages refuses, as one plain sentence and before anything is read or written, what the
//     old route took: hours that are not a whole number from 1 to 720 (and any hours on an
//     on-booking stage), more than 24 stages, the same stage twice;
//   - the transaction takes `pg_advisory_xact_lock(hashtext('atr:' || type))` first, so two saves
//     of one type take turns instead of both deleting what they could see and both inserting (two
//     identical stages: every patient texted twice);
//   - a stage that is unchanged keeps its id. The "already reminded" ledger
//     (`appointment_type_reminder_sends`) goes with a stage when the stage is deleted, and the
//     screen re-sends every stage on every save, so a delete-all-and-insert save emptied the
//     ledger and let a reminder be sent again; only a switched stage is updated, only a removed
//     one deleted, only a new one inserted;
//   - the templates the stages use are locked before their text is checked (stageTemplateRefusal).
// The unique index of migration 0238 is the net under all of it.
appointmentTypeRemindersApp.put('/:appointmentTypeId', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)

  if (!(await checkPermission(c, user.id, MODULE as string, ACTIONS.UPDATE as string))) {
    return c.json({ error: 'Unauthorized' }, 403)
  }

  const typeParam = c.req.param('appointmentTypeId')
  if (!TYPE_PARAM.test(typeParam)) return c.json({ error: 'Invalid appointment type id' }, 400)
  const isDefault = typeParam === 'default'
  // An id is a uuid whichever case it was written in: one lock, one type.
  const typeKey = typeParam.toLowerCase()
  const appointmentTypeId = isDefault ? null : typeKey

  try {
    const parsed = parseStages(await c.req.json().catch(() => null))
    if (!parsed.ok) return c.json({ error: parsed.error }, 400)
    const { stages } = parsed
    const db = getDb(env.DATABASE_URL)

    const refusal = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`atr:${typeKey}`}))`)

      if (stages.length > 0) {
        const refused = await stageTemplateRefusal(tx, appointmentTypeId, stages)
        if (refused) return refused
      }

      const stored = await tx
        .select({
          id: appointmentTypeReminders.id,
          triggerType: appointmentTypeReminders.triggerType,
          offsetHours: appointmentTypeReminders.offsetHours,
          templateId: appointmentTypeReminders.templateId,
          isActive: appointmentTypeReminders.isActive,
        })
        .from(appointmentTypeReminders)
        .where(
          appointmentTypeId === null
            ? isNull(appointmentTypeReminders.appointmentTypeId)
            : eq(appointmentTypeReminders.appointmentTypeId, appointmentTypeId)
        )
      const plan = planStageChanges(
        stored.map((s) => ({
          ...s,
          triggerType: s.triggerType as Stage['triggerType'],
        })),
        stages
      )

      if (plan.remove.length > 0) {
        await tx
          .delete(appointmentTypeReminders)
          .where(inArray(appointmentTypeReminders.id, plan.remove))
      }
      for (const change of plan.switch) {
        await tx
          .update(appointmentTypeReminders)
          .set({ isActive: change.isActive, updatedAt: new Date() })
          .where(eq(appointmentTypeReminders.id, change.id))
      }
      if (plan.add.length > 0) {
        await tx.insert(appointmentTypeReminders).values(
          plan.add.map((s) => ({
            appointmentTypeId,
            triggerType: s.triggerType,
            offsetHours: s.offsetHours,
            templateId: s.templateId,
            isActive: s.isActive,
          }))
        )
      }
      return null
    })
    if (refusal) return c.json({ error: refusal }, 400)

    return c.json({ success: true })
  } catch (error) {
    // The unique index (one stage per type, trigger, hours and template) found a copy: another save
    // of the same stage landed first. Nothing of this one was kept.
    if (isUniqueViolation(error)) {
      return c.json(
        {
          error:
            'These reminders were saved by someone else a moment ago. Reload the page and try again.',
          code: 'STAGES_CHANGED',
        },
        409
      )
    }
    logError(error, { route: 'appointment-type-reminders.put', userId: user.id })
    return c.json({ error: 'Failed to save appointment type reminders' }, 500)
  }
})

export { appointmentTypeRemindersApp }

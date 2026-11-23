/**
 * The reminder stages of an appointment type (or of "default"), as the stage save reads and writes
 * them: what a save may contain, and what changes when the list is saved over what is stored
 * (routes/appointment-type-reminders.ts, `PUT /api/appointment-type-reminders/:typeId`).
 *
 * Validation (audit items 3-20 and sec-15): the screen checks these too, but the route is the only
 * door, and the old one took any number of hours (0, -5, 1.5, 10 000), any number of stages and the
 * same stage twice — which texts every patient twice. Every refusal is ONE plain sentence for a
 * clinic owner (the toast shows it as it is), never a list of validation issues.
 *
 * The save is by difference (audit 2, L2-7): a stage is the same stage when its trigger, hours and
 * template are the same (the unique index of migration 0238 is on exactly that). The same stage
 * keeps its id — so the "already reminded" ledger, `appointment_type_reminder_sends`, which is
 * deleted with a stage, survives a save that changes nothing — and only its on/off switch can
 * change; a stage that is no longer in the list is deleted, one that is new is inserted.
 */

export const TRIGGER_TYPES = ['on_booking', 'before_appointment'] as const
export type TriggerType = (typeof TRIGGER_TYPES)[number]

/** The most stages one save may hold. */
export const MAX_STAGES = 24
/** The hours a "before the appointment" stage may be set to: 1 hour to 30 days. */
export const MIN_STAGE_HOURS = 1
export const MAX_STAGE_HOURS = 720

/** The sentences a refused save answers with. */
export const STAGE_REFUSALS = {
  unreadable: 'The reminders could not be read. Reload the page and try again.',
  noTemplate: 'Choose a message for every reminder.',
  tooMany: `A list can have at most ${MAX_STAGES} reminders. Remove some and save again.`,
  hoursMissing: `Enter how many hours before the appointment to send it (${MIN_STAGE_HOURS} or more).`,
  hoursNotWhole: 'Enter the hours as a whole number, such as 24.',
  hoursTooMany: `A reminder cannot be sent more than ${MAX_STAGE_HOURS} hours (30 days) before the appointment.`,
  hoursOnBooking:
    'A reminder sent when the appointment is booked has no hours. Leave the hours empty.',
  duplicate: 'Two reminders have the same timing and the same message. Remove one of them.',
} as const

/** A stage as a save holds it once it has been checked. */
export interface Stage {
  triggerType: TriggerType
  /** Whole hours (1 to 720) for "before the appointment"; null when the stage is sent on booking. */
  offsetHours: number | null
  /** Lower case, as the database writes it. */
  templateId: string
  isActive: boolean
}

export type StageParse = { ok: true; stages: Stage[] } | { ok: false; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The key two stages share when they are the same stage (the unique index's, with NULL hours as -1). */
export function stageKey(stage: Pick<Stage, 'triggerType' | 'offsetHours' | 'templateId'>): string {
  return `${stage.triggerType}|${stage.offsetHours ?? -1}|${stage.templateId.toLowerCase()}`
}

/** The sentence for hours that are not allowed for this trigger, or null when they are. */
function hoursRefusal(triggerType: TriggerType, hours: unknown): string | null {
  if (triggerType === 'on_booking') {
    return hours === undefined || hours === null ? null : STAGE_REFUSALS.hoursOnBooking
  }
  if (typeof hours !== 'number' || Number.isNaN(hours)) return STAGE_REFUSALS.hoursMissing
  if (!Number.isInteger(hours)) {
    // A fraction is "a number", but not a whole one; a fraction below 1 is simply too few.
    return hours < MIN_STAGE_HOURS ? STAGE_REFUSALS.hoursMissing : STAGE_REFUSALS.hoursNotWhole
  }
  if (hours < MIN_STAGE_HOURS) return STAGE_REFUSALS.hoursMissing
  if (hours > MAX_STAGE_HOURS) return STAGE_REFUSALS.hoursTooMany
  return null
}

/**
 * Read a save's body: the list of stages, each checked, in the order they were sent. The first
 * thing wrong is the answer, so the count is looked at before the stages and the stages before the
 * pairs. Nothing here touches the database.
 */
export function parseStages(body: unknown): StageParse {
  const list = (body as { reminders?: unknown } | null)?.reminders
  if (!Array.isArray(list)) return { ok: false, error: STAGE_REFUSALS.unreadable }
  if (list.length > MAX_STAGES) return { ok: false, error: STAGE_REFUSALS.tooMany }

  const stages: Stage[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: STAGE_REFUSALS.unreadable }
    }
    const { triggerType, offsetHours, templateId, isActive } = raw as Record<string, unknown>
    if (triggerType !== 'on_booking' && triggerType !== 'before_appointment') {
      return { ok: false, error: STAGE_REFUSALS.unreadable }
    }
    if (typeof templateId !== 'string' || !UUID.test(templateId)) {
      return { ok: false, error: STAGE_REFUSALS.noTemplate }
    }
    // As it was sent: switched off stays off. Only a stage that says nothing is on.
    if (isActive !== undefined && typeof isActive !== 'boolean') {
      return { ok: false, error: STAGE_REFUSALS.unreadable }
    }
    const refusal = hoursRefusal(triggerType, offsetHours)
    if (refusal) return { ok: false, error: refusal }

    const stage: Stage = {
      triggerType,
      offsetHours: triggerType === 'on_booking' ? null : (offsetHours as number),
      templateId: templateId.toLowerCase(),
      isActive: isActive ?? true,
    }
    const key = stageKey(stage)
    if (seen.has(key)) return { ok: false, error: STAGE_REFUSALS.duplicate }
    seen.add(key)
    stages.push(stage)
  }
  return { ok: true, stages }
}

/** A stage as it is stored. */
export interface StoredStage extends Stage {
  id: string
}

export interface StagePlan {
  /** Ids of the stored stages that are not in the list any more. */
  remove: string[]
  /** Stored stages that are in the list with their switch turned the other way. */
  switch: Array<{ id: string; isActive: boolean }>
  /** Stages in the list that are not stored. */
  add: Stage[]
}

/**
 * What saving `wanted` over `stored` changes. Stages are matched on `stageKey`, so a stage that is
 * unchanged appears nowhere in the plan.
 */
export function planStageChanges(
  stored: readonly StoredStage[],
  wanted: readonly Stage[]
): StagePlan {
  const have = new Map(stored.map((s) => [stageKey(s), s]))
  const want = new Map(wanted.map((s) => [stageKey(s), s]))
  return {
    remove: stored.filter((s) => !want.has(stageKey(s))).map((s) => s.id),
    switch: wanted.flatMap((s) => {
      const kept = have.get(stageKey(s))
      return kept && kept.isActive !== s.isActive ? [{ id: kept.id, isActive: s.isActive }] : []
    }),
    add: wanted.filter((s) => !have.has(stageKey(s))),
  }
}

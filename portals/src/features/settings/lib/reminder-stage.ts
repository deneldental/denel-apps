/**
 * Settings → Scheduling → Reminders: what a stage's hours may be, and how a stage is spoken of.
 *
 * A "Before Appointment" stage sends that many hours before the visit. With no hours, zero or a
 * negative number the scheduler skips it, so it was saved with "Reminders updated successfully" and
 * never sent. A stage's hours are a whole number from 1 to 720 (30 days): the server refuses any
 * other number (backend/src/lib/reminder-stages.ts), so the box says so before the save does.
 */

/**
 * The most hours before the appointment a stage may be set to. The server's limit
 * (`MAX_STAGE_HOURS` in backend/src/lib/reminder-stages.ts); backend/tests/unit/
 * reminder-stage-limits-agree.test.ts fails when the two differ.
 */
export const MAX_STAGE_HOURS = 720

export const STAGE_HOURS_MESSAGE = `Enter how many hours before the appointment to send it (1 to ${MAX_STAGE_HOURS}).`

/** The hours typed into the box, or null when they are not a whole number from 1 to 720. */
export function parseStageHours(raw: string): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const hours = Number(text)
  return Number.isSafeInteger(hours) && hours >= 1 && hours <= MAX_STAGE_HOURS ? hours : null
}

export interface StageTimingInput {
  triggerType: 'on_booking' | 'before_appointment'
  offsetHours: number | null
}

/** A stored stage's hours when they are usable, else null. */
function usableHours(rule: StageTimingInput): number | null {
  const hours = rule.offsetHours
  return typeof hours === 'number' && Number.isInteger(hours) && hours >= 1 ? hours : null
}

/** "1 hour before", "24 hours before". */
export const hoursBefore = (hours: number): string =>
  `${hours} ${hours === 1 ? 'hour' : 'hours'} before`

/** What the table's Send column says about a stage; `neverSent` when it has no time to go by. */
export function stageTiming(rule: StageTimingInput): { text: string; neverSent: boolean } {
  if (rule.triggerType === 'on_booking') return { text: 'Immediate', neverSent: false }
  const hours = usableHours(rule)
  return hours === null
    ? { text: 'Time not set - never sent', neverSent: true }
    : { text: hoursBefore(hours), neverSent: false }
}

/** The question asked before a stage is deleted, naming the stage and saying what follows. */
export function deleteQuestion(rule: StageTimingInput): { title: string; description: string } {
  if (rule.triggerType === 'on_booking') {
    return {
      title: 'Delete the on-booking reminder?',
      description: 'Patients will stop getting it. You can add it again with Add Stage.',
    }
  }
  const hours = usableHours(rule)
  if (hours === null) {
    return {
      title: 'Delete the reminder that has no time set?',
      description:
        'It is never sent, because no time is set. You can add a new one with Add Stage.',
    }
  }
  return {
    title: `Delete the ${hours}-${hours === 1 ? 'hour' : 'hours'}-before reminder?`,
    description: 'Patients will stop getting it. You can add it again with Add Stage.',
  }
}

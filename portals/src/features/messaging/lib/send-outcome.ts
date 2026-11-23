import { patientCount } from './send-confirmation'

/**
 * What `POST /api/sms/send` says about a batch it did not refuse: `accepted` patients were queued,
 * `skippedDoNotContact` were left out because they asked not to be contacted or are archived (the
 * one counter holds both), and when nobody was left to text it answers `status: 'skipped'` with a
 * `message`. Every screen that sends through it said "queued" from the number IT sent, so a patient
 * the server dropped was reported as texted (final review R2-1 / R3a-05; archived: Task 8.12).
 */
export interface SendAnswer {
  status?: string
  message?: string
  accepted?: number
  skippedDoNotContact?: number
}

/** What a screen tells the person once the server accepted (or skipped) the batch. */
export type SendOutcome =
  | { kind: 'nothing'; text: string }
  | { kind: 'queued'; text: string; leftOut: number }

const NOTHING_SENT =
  'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.'

/**
 * Why patients were left out of a batch, in one sentence: "3 left out because they asked not to be
 * contacted or are archived." The texts and the e-mails leave them out for the same reason, so every
 * screen that says so says it with this (the e-mail composer, `email-composer-tab.tsx`, too).
 */
export function leftOutSentence(leftOut: number): string {
  return `${leftOut} left out because they asked not to be contacted or are archived.`
}

/**
 * @param answer what the server said
 * @param asked how many recipients the screen sent (used when the server did not say)
 * @param whenAllQueued the screen's own sentence when everyone was queued, e.g. "Text queued for 3
 *   patients." — kept as each screen words it; only a batch that lost patients says the counts
 */
export function sendOutcome(
  answer: SendAnswer,
  asked: number,
  whenAllQueued: (queued: number) => string
): SendOutcome {
  if (answer.status === 'skipped' || answer.accepted === 0) {
    return { kind: 'nothing', text: answer.message?.trim() || NOTHING_SENT }
  }
  const queued = typeof answer.accepted === 'number' ? answer.accepted : asked
  const leftOut = answer.skippedDoNotContact ?? 0
  if (leftOut <= 0) return { kind: 'queued', text: whenAllQueued(queued), leftOut: 0 }
  return {
    kind: 'queued',
    text: `Queued for ${patientCount(queued)}; ${leftOutSentence(leftOut)}`,
    leftOut,
  }
}

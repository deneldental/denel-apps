/**
 * One line of what a case stage says, for a list that shows many of them (the doctor's "Recent Medical
 * Records" card, Task 8.15): the first complaint, the first coded diagnosis, the first medicine, else the
 * start of the stage's own notes. `null` when the stage says nothing a line can carry, and the card then
 * shows the stage's name alone.
 *
 * The stage's `data` is free-form JSON written by the portal's stage forms, so every read is checked.
 * (The patient app's own, patient-safe summary is `summarizeStage` in `routes/patient-portal.ts`: it
 * leaves out what staff alone may read, this does not.)
 */

const NOTE_LENGTH = 120

/** A non-empty string, trimmed, or null. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** The first element of `value` when it is a list of objects, else null. */
function firstObject(value: unknown): Record<string, unknown> | null {
  if (!Array.isArray(value)) return null
  const first = value[0]
  return first && typeof first === 'object' ? (first as Record<string, unknown>) : null
}

export function stageSummaryText(stageType: string, data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>

  // A coded diagnosis: "K02.1 — Caries of dentine".
  const coded = firstObject(d.icd10Codes)
  if (coded) {
    const code = text(coded.code)
    const title = text(coded.title)
    if (code && title) return `${code} — ${title}`
    const only = code ?? title
    if (only) return only
  }

  // The stages that pick from a list (complaints, history, review items): the first pick, as it was named
  // when it was picked.
  const pick = firstObject(d.items)
  const picked = pick ? (text(pick.displayName) ?? text(pick.name)) : null
  if (picked) return picked

  // The older single-field forms, and a prescription's first medicine.
  const written = text(d.chiefComplaint) ?? text(d.complaint)
  if (written) return written
  if (stageType === 'prescription') {
    const medicine = text(firstObject(d.medications)?.medication) ?? text(d.medication)
    if (medicine) return medicine
  }

  const notes = text(d.notes)
  if (!notes) return null
  return notes.length > NOTE_LENGTH ? `${notes.slice(0, NOTE_LENGTH).trimEnd()}…` : notes
}

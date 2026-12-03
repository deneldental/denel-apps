/**
 * One line of what a case stage says, for a list that shows many of them (the doctor's "Recent Medical
 * Records" card, Task 8.15): the first complaint, the first coded diagnosis, the first medicine, the conditions
 * marked on a dental chart or the examination findings (Task 8.22-F), else the start of the stage's own notes.
 * `null` when the stage says nothing a line can carry, and the card then shows the stage's name alone.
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

/** A line of free text, cut to `NOTE_LENGTH` characters and an ellipsis, as every stage's notes are. */
function cut(value: string): string {
  return value.length > NOTE_LENGTH ? `${value.slice(0, NOTE_LENGTH).trimEnd()}…` : value
}

/** How many marked conditions of a dental chart the line names before it counts the rest. */
const CONDITIONS_NAMED = 3

/**
 * An examination stage is one of two things (`data.subType`, as the portal's form saves it): a dental chart (the
 * marked `conditions`, each with its `label`, and `chartNotes`) or general findings (the `examTypeName` picked,
 * `images`, and `diagnosisNotes`). Neither keeps its words under a key the line reads, so the stage read as
 * "Examination" alone (Task 8.22-F, P2-234).
 *
 * A chart is told by the conditions marked, each once and never by tooth number: the number is stored as FDI,
 * and the clinic's notation (FDI, Universal or Palmer) is the screen's to show, not this line's. Images are
 * counted and never read (each is a data address). `null` when the stage holds none of it.
 */
function examinationSummary(d: Record<string, unknown>): string | null {
  const labels: string[] = []
  if (Array.isArray(d.conditions)) {
    for (const entry of d.conditions) {
      const condition =
        entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null
      const label = text(condition?.label) ?? text(condition?.type)
      if (label && !labels.includes(label)) labels.push(label)
    }
  }
  if (labels.length > 0) {
    const named = labels.slice(0, CONDITIONS_NAMED).join(', ')
    const rest = labels.length - CONDITIONS_NAMED
    return rest > 0 ? `${named} +${rest} more` : named
  }

  const kind = text(d.examTypeName)
  const notes = text(d.diagnosisNotes) ?? text(d.chartNotes)
  if (kind && notes) return cut(`${kind} — ${notes}`)
  if (kind) return kind
  if (notes) return cut(notes)

  const photos = Array.isArray(d.images) ? d.images.length : 0
  return photos > 0 ? `${photos} image${photos === 1 ? '' : 's'}` : null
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
  if (stageType === 'examination') {
    const found = examinationSummary(d)
    if (found) return found
  }

  const notes = text(d.notes)
  return notes ? cut(notes) : null
}

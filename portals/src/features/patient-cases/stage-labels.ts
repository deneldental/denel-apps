/**
 * The words the case page, the print sheet and the stage sheets use for a stage and for a visit's
 * groups of stages (Task 8.14, P2-11). Pure: no component, so a test can read it on its own.
 *
 * One map for all of them. The case page used to keep a second, shorter one and showed the raw key
 * ("presenting_complaint") for the stages it lacked. `stage-labels.test.ts` reads the server's list of
 * stage types (`VALID_STAGE_TYPES` in `backend/src/routes/patient-cases.ts`), so a type added there
 * without a label fails.
 */

// ─── Stage label map ──────────────────────────────────────────────────────────

export const STAGE_LABEL: Record<string, string> = {
  // v1 legacy
  patient_concern: 'Patient Concern',
  oral_health: 'Oral Health',
  // v2
  presenting_complaint: 'Presenting Complaint',
  history_of_presenting_complaint: 'History of Presenting Complaints',
  past_medical_surgical_history: 'Past Medical & Surgical History',
  drug_history_allergies: 'Drug History & Allergies',
  social_history: 'Social History',
  diagnosis: 'Diagnosis',
  examination: 'Examination',
  treatment_plan: 'Treatment Plan',
  // Estimate step (0168): the server accepts it, nothing writes it from the portal today
  estimate: 'Estimate',
  prescription: 'Prescription',
  // §2.5 — merged Review stage; legacy entries kept readable
  review: 'Review',
  dental_review: 'Dental Review',
  ortho_review: 'Ortho Review',
}

/** A stage's name for a person: the map's, else its key as words (`some_new_stage` → "Some New Stage"). */
export function stageLabel(key: string): string {
  const known = STAGE_LABEL[key]
  if (known) return known
  return key
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

// ─── Removing a stage ─────────────────────────────────────────────────────────

/**
 * What the "Remove stage" dialog says (X4). `DELETE /api/patient-cases/:id/stages/:stageId` is a soft
 * delete: the stage is taken off the case, marked with who removed it and when, and nothing else is
 * undone. A prescription stage wrote its drugs when it was added and took stock for the ones linked
 * to an inventory item; removing the stage puts neither back.
 */
export function removeStageText(stageType: string | undefined): string {
  const text =
    'This takes the stage off the case. The system keeps a record of who removed it and when.'
  return stageType === 'prescription' ? `${text} Stock already taken for it is not put back.` : text
}

// ─── A visit's groups of stages ───────────────────────────────────────────────

/** Heading of the stages of a visit that belong to no plan item, when the visit also has some that do. */
export const UNLINKED_GROUP_TITLE = 'Notes not tied to a treatment'

/**
 * The heading of one group of a visit's stages. A visit's stages are grouped by the plan item they
 * belong to (`planItemId`); "unlinked" means attached to none. A group that belongs to an item is
 * headed by the item's name (`title`; "Treatment" when the item cannot be found any more). The group
 * that belongs to none is titled `UNLINKED_GROUP_TITLE` beside a group that does, and has no heading
 * at all (`null`) when it is all the visit has: a heading would only split nothing.
 */
export function visitGroupTitle(
  group: { planItemId: string | null; title?: string },
  visitHasLinkedGroups: boolean
): string | null {
  if (group.planItemId) return group.title?.trim() || 'Treatment'
  return visitHasLinkedGroups ? UNLINKED_GROUP_TITLE : null
}

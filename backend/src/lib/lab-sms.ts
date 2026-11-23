/**
 * The per-status lab texts (`lab_status:<status>` in the SMS templates store), e.g. "Hi
 * {recipientFirstName}, your {service}{forPatient} is ready. … - {clinicName}". Every one of them can
 * use these placeholders — SMS_TEMPLATE_REGISTRY in @denel/utils lists them for the SMS Templates
 * page. The text goes to a child's guardian, so it greets the guardian and names the child
 * (`textAudience`, Task 8.9); `{firstName}` stays the patient, for a text stored with it.
 */
import { clinicDate, firstNameOf, textAudience } from '@denel/utils'
import { and, eq } from 'drizzle-orm'
import type { DB } from '../db'
import { labCases, reminderTemplates } from '../db/schema'
import { contactPhoneOf } from './patient-contact'
import { clinicNameForSms, renderSms } from './sms-templates'

export type LabSmsVars = {
  firstName: string
  /**
   * Who the text is for (`textAudience`): the guardian of a child, else the patient.
   * `composeLabUpdateMessage` always names all three. A caller that names no first name or no
   * `forPatient` gets the adult's reading (the first name, nothing after the service), which is what
   * the six shipped lab texts need, so none is left in braces.
   */
  recipientName?: string
  recipientFirstName?: string
  /** " for Kojo" for a child's text, '' for an adult's. */
  forPatient?: string
  service: string
  expectedDate: string
  /** clinicNameForSms() — Clinic Info's Short name. */
  clinicName: string
}

export function renderLabTemplate(tpl: string, vars: LabSmsVars): string {
  const { recipientName, recipientFirstName, forPatient, ...rest } = vars
  return renderSms(tpl, {
    ...rest,
    ...(recipientName === undefined ? {} : { recipientName }),
    recipientFirstName: recipientFirstName ?? vars.firstName,
    forPatient: forPatient ?? '',
  })
}

/** The expected-back date as a lab text writes it, in clinic time: `12 Nov 2026`, or `TBD`. */
function labDate(d: string | Date | null | undefined): string {
  if (!d) return 'TBD'
  const dt = new Date(d)
  if (Number.isNaN(dt.getTime())) return 'TBD'
  return clinicDate(dt)
}

/**
 * Compose the per-status patient-update SMS for a case. Returns `{ noTemplate }` when the target
 * status has no template (e.g. Ordered) → no SMS is sent. `patient.phone` is the number to text:
 * the guardian's for a child (batch B1, 3-5), who has none of their own.
 */
export async function composeLabUpdateMessage(db: DB, caseId: string, statusName: string) {
  const row = await db.query.labCases.findFirst({
    where: eq(labCases.id, caseId),
    with: { patient: true },
  })
  if (!row) return { error: 'Case not found' as const }
  // Resolve the SMS body from the central CRM SMS Templates store by key
  // (`lab_status:<status>`). One edit there applies everywhere. An absent or
  // inactive template means this status sends no SMS (e.g. Ordered).
  const [stage] = await db
    .select({ messageTemplate: reminderTemplates.messageTemplate })
    .from(reminderTemplates)
    .where(
      and(
        eq(reminderTemplates.key, `lab_status:${statusName}`),
        eq(reminderTemplates.isActive, true)
      )
    )
    .limit(1)
  const patient = row.patient
    ? {
        id: row.patient.id,
        phone: contactPhoneOf(row.patient),
        doNotContact: row.patient.doNotContact,
      }
    : null
  const tpl = stage?.messageTemplate?.trim()
  if (!tpl) return { noTemplate: true as const, patient }
  const message = renderLabTemplate(tpl, {
    firstName: firstNameOf(row.patient?.name),
    ...textAudience(row.patient ?? {}),
    service: row.serviceName ?? 'lab case',
    expectedDate: labDate(row.expectedReturn),
    clinicName: await clinicNameForSms(),
  })
  return { message, patient }
}

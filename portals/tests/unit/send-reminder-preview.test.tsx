/**
 * Appointments → "Send reminder": the preview shows the text the patient gets (final review R3a-04).
 *
 * The dialog previewed `Hi X, reminder: appointment at Denel Dental on 11/02/2026 at 10:00 AM with
 * Dr Y. Confirm or cancel: <confirmation-link>` — the literal clinic name and a US month-first date
 * in the browser's zone — while the server sends the registry text with the clinic's Short name and
 * the day and time as every patient text writes them (`clinicDayAndTime`: the clinic's zone,
 * "Mon, 2 Nov" and "10:00 am"). The receptionist approved a text the patient did not get.
 */
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { screen, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))

import {
  type ActionAppointment,
  buildReminderPreview,
  SendReminderDialog,
} from '@/features/appointments/components/appointment-action-dialogs'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.clearAllMocks())

const VISIT: ActionAppointment = {
  id: 'a-1',
  date: '2026-11-02T10:00:00Z',
  patient: { name: 'Ama Mensah', phone: '0240000001' },
  doctor: { user: { name: 'Dr Kofi Asante' } },
}

describe('the reminder preview is the text the server sends', () => {
  it('uses the clinic’s Short name and the clinic’s way of writing the day and time', () => {
    expect(buildReminderPreview(VISIT, 'Smile Dental')).toBe(
      'Hi Ama Mensah, reminder: appointment at Smile Dental on Mon, 2 Nov at 10:00 am with Dr Kofi Asante. Confirm or cancel: <confirmation-link>'
    )
  })

  it('is the registry’s text, with the link left for the server to make', () => {
    const preview = buildReminderPreview(VISIT, 'Smile Dental')

    // The same words as the shipped text, just filled (Task 8.9: it names its reader, and — for an
    // adult — nothing after "appointment").
    const shape = SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText
      .replace('{recipientName}', 'Ama Mensah')
      .replace('{forPatient}', '')
      .replace('{clinicName}', 'Smile Dental')
      .replace('{date}', 'Mon, 2 Nov')
      .replace('{time}', '10:00 am')
      .replace('{doctor}', 'Dr Kofi Asante')
      .replace('{url}', '<confirmation-link>')
    expect(preview).toBe(shape)
    expect(preview).not.toMatch(/\d{2}\/\d{2}\/\d{4}/)
    expect(preview).not.toMatch(/\b(AM|PM)\b/)
    expect(preview).not.toContain('{')
  })

  // Task 8.9 (P2-25): the link goes to a child's guardian, so the preview — which is the text the
  // server sends — is addressed to the guardian and says whose appointment it is.
  it("is addressed to a child's guardian and names the child", () => {
    const child: ActionAppointment = {
      ...VISIT,
      patient: {
        name: 'Kojo Mensah',
        phone: null,
        isChild: true,
        guardianName: 'Abena Mensimah',
        guardianPhone: '0200000002',
      },
    }

    expect(buildReminderPreview(child, 'Smile Dental')).toBe(
      'Hi Abena Mensimah, reminder: appointment for Kojo at Smile Dental on Mon, 2 Nov at 10:00 am with Dr Kofi Asante. Confirm or cancel: <confirmation-link>'
    )
    expect(buildReminderPreview(child, 'Smile Dental')).not.toContain('{')
    // No guardian name stored: the server's fallback; no guardian number: the child is the reader.
    expect(
      buildReminderPreview(
        { ...child, patient: { ...child.patient, guardianName: null } },
        'Smile Dental'
      )
    ).toContain('Hi Parent/Guardian, reminder: appointment for Kojo at ')
    expect(
      buildReminderPreview(
        { ...child, patient: { ...child.patient, guardianPhone: null } },
        'Smile Dental'
      )
    ).toContain('Hi Kojo Mensah, reminder: appointment at ')
  })

  it('says "your doctor" and "Patient" when the visit does not name them, as the server does', () => {
    expect(
      buildReminderPreview({ id: 'a-2', date: '2026-11-02T10:00:00Z' }, 'Smile Dental')
    ).toContain(
      'Hi Patient, reminder: appointment at Smile Dental on Mon, 2 Nov at 10:00 am with your doctor.'
    )
  })

  it('shows the same text in the dialog the receptionist reads', async () => {
    renderWithRouter(<SendReminderDialog open onOpenChange={() => undefined} appointment={VISIT} />)

    expect(
      await screen.findByText(
        'Hi Ama Mensah, reminder: appointment at Smile Dental on Mon, 2 Nov at 10:00 am with Dr Kofi Asante. Confirm or cancel: <confirmation-link>'
      )
    ).toBeInTheDocument()
  })
})

// Task 8.9 (P2-69): the dialog named the child and gated on the child's OWN phone, which the Edit sheet
// clears for a child, so it warned "No phone number on file" and switched Send off although the server
// (send-confirmation) texts the guardian's number. The To row, the warning and the Send button now use
// the number the server texts (`reminderRecipient`).
describe('the dialog names and gates on the number the server texts (P2-69)', () => {
  const CHILD = {
    name: 'Kojo Mensah',
    phone: null,
    isChild: true,
    guardianName: 'Abena Mensimah',
    guardianPhone: '0200000002',
  }
  const open = (patient: ActionAppointment['patient']) =>
    renderWithRouter(
      <SendReminderDialog open onOpenChange={() => undefined} appointment={{ ...VISIT, patient }} />
    )

  it('a child with a guardian number: the To row names the guardian and her number, and Send is enabled', async () => {
    open(CHILD)

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Abena Mensimah (guardian of Kojo) · 0200000002')
    ).toBeInTheDocument()
    expect(within(dialog).queryByText(/No phone number on file/)).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send reminder' })).toBeEnabled()
    // The child's name is not the one it is "To".
    expect(within(dialog).queryByText(/^Kojo Mensah/)).not.toBeInTheDocument()
    // Who will read it, in words.
    expect(
      within(dialog).getByText(/The child.s guardian will receive an SMS reminder/)
    ).toBeInTheDocument()
  })

  it("an adult's To row and Send button are unchanged", async () => {
    open({ name: 'Ama Mensah', phone: '0240000001', isChild: false, guardianPhone: null })

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Ama Mensah · 0240000001')).toBeInTheDocument()
    expect(within(dialog).queryByText(/No phone number on file/)).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send reminder' })).toBeEnabled()
    expect(within(dialog).getByText(/The patient will receive an SMS reminder/)).toBeInTheDocument()
  })

  it('a child with no guardian number and no phone of their own: the warning shows and Send is disabled', async () => {
    open({ ...CHILD, guardianPhone: '   ' })

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/No phone number on file/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send reminder' })).toBeDisabled()
    // Nobody to text: the To row says who the patient is, with no number.
    expect(within(dialog).getByText('Kojo Mensah')).toBeInTheDocument()
  })

  it('an adult with no phone number: the warning shows and Send is disabled, as before', async () => {
    open({ name: 'Ama Mensah', phone: '  ', isChild: false })

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/No phone number on file/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Send reminder' })).toBeDisabled()
  })
})

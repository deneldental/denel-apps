/**
 * The template pickers of reminders the scheduler sends (Task 4.4 fix round 2, part B; review I5).
 *
 * CRM → Scheduled reminders and Appointments → Reminders → Schedule copy a template into a
 * scheduled reminder (a third copy, a patient's SMS reminders tab, was an orphan that nothing
 * mounted and was removed in fix batch F1, 3-18); the scheduler fills only the details a reminder
 * can fill (first name, full name, the clinic's name, the date and time it is sent). These pickers
 * offered every template — the confirmation link's {url}, a payment's {amount} — and their previews
 * filled {name} and {{patient_name}}, which the scheduler never does. A template a reminder can't
 * fill is now shown but not offered, and the preview shows what the patient will get.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({ onChange }: { onChange: (id: string, p: unknown) => void }) => (
    <button type="button" onClick={() => onChange('p1', { id: 'p1', name: 'Ama Mensah' })}>
      Pick Ama
    </button>
  ),
}))

import { ScheduleSheet } from '@/features/appointments/pages/reminders'
import { ScheduledRemindersTab } from '@/features/crm/components/scheduled-reminders-tab'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const SAFE = {
  id: 't-safe',
  name: 'Appointment — Reminder',
  messageTemplate: 'Hi {Patientname} ({FIRSTNAME}), see you on {date} — {clinicName}',
}
/** The visit the Schedule form finds for the patient (Task 8.9): Tuesday 10 November, 7:50 pm. */
const NEXT_VISIT = { id: 'a-1', date: '2099-11-10T19:50:00.000Z', status: 'scheduled' }
const UNSAFE = {
  id: 't-link',
  name: 'Appointment — Confirmation link',
  messageTemplate: 'Hi {name}, confirm here: {url}',
}

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.includes('reminder-templates')) return { success: true, data: [UNSAFE, SAFE] }
    if (url.startsWith('/api/appointments')) return { success: true, data: [NEXT_VISIT] }
    if (url.startsWith('/api/scheduled-reminders')) return { success: true, data: [] }
    return { success: false, error: `unexpected GET ${url}` }
  }) as never)
})
afterEach(() => vi.resetAllMocks())

/** Open the one template picker in `container` and check what it offers. */
async function expectOnlySafeOffered(container: HTMLElement) {
  // Fix batch F1, UX-5: the reason is on the page without opening the picker, and the picker points
  // to it — a keyboard or screen-reader user never reaches a disabled option.
  const note = await within(container).findByText(/Not offered:/)
  expect(note).toHaveTextContent(
    "Not offered: “Appointment — Confirmation link” — it needs details this message can't fill."
  )
  expect(within(container).getByRole('combobox')).toHaveAttribute('aria-describedby', note.id)

  fireEvent.click(within(container).getByRole('combobox'))
  const link = await screen.findByRole('option', { name: /Confirmation link/ })
  expect(link).toHaveAttribute('aria-disabled', 'true')
  expect(link).toHaveTextContent("needs details a reminder can't fill")
  const safe = screen.getByRole('option', { name: /Appointment — Reminder/ })
  expect(safe).not.toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(safe)
}

describe('CRM → Scheduled reminders', () => {
  it("does not offer a template a reminder can't fill, and previews what the patient gets", async () => {
    renderWithRouter(<ScheduledRemindersTab />)
    fireEvent.click(await screen.findByRole('button', { name: /Schedule Reminder/ }))
    const sheet = await screen.findByRole('dialog')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pick Ama' }))

    await expectOnlySafeOffered(sheet)

    expect(
      within(sheet).getByText('Hi Ama Mensah (Ama), see you on Tue, 3 Nov — Smile Dental')
    ).toBeInTheDocument()
  })
})

// Task 8.9 (E3): the "Not offered: “Appointment — Confirmation link” — it needs details this message
// can't fill" paragraph named a template by its internal name to the people who schedule reminders,
// and a greyed row told them nothing they could act on. This form now lists only the texts a reminder
// can fill, and says so plainly when there are none. (The CRM tab above, and the Settings and Bulk
// pickers, keep the note and the greyed rows.)
describe('Appointments → Reminders → Schedule a Reminder', () => {
  function openSheet(templates: unknown[]) {
    renderWithRouter(
      <ScheduleSheet
        open
        onOpenChange={() => {}}
        templates={templates as never}
        onCreated={() => {}}
      />
    )
    return screen.findByRole('dialog')
  }

  it('lists only the templates a reminder can fill — no note, no greyed row — and previews what the patient gets', async () => {
    const sheet = await openSheet([UNSAFE, SAFE])
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pick Ama' }))

    // The paragraph that listed internal names is gone, and so is the pointer to it.
    expect(within(sheet).queryByText(/Not offered/)).not.toBeInTheDocument()
    expect(within(sheet).queryByText(/Confirmation link/)).not.toBeInTheDocument()
    const picker = within(sheet).getByRole('combobox')
    expect(picker).not.toHaveAttribute('aria-describedby')

    fireEvent.click(picker)
    const options = await screen.findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['Appointment — Reminder'])
    expect(options[0]).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(options[0])

    // The date is the patient's next appointment, which the form looked up (Tue 10 Nov), not the sample.
    expect(
      await within(sheet).findByText('Hi Ama Mensah (Ama), see you on Tue, 10 Nov — Smile Dental')
    ).toBeInTheDocument()
  })

  it('only fillable templates are listed; an empty list says so', async () => {
    // Nothing a reminder can fill: the confirmation link's text needs {doctor} and {url}.
    const sheet = await openSheet([UNSAFE])

    expect(
      within(sheet).getByText(
        'No reminder texts are set up yet. An administrator adds them under CRM > SMS Templates.'
      )
    ).toBeInTheDocument()
    // Nothing to choose, and no internal template name on the page.
    expect(within(sheet).getByRole('combobox')).toBeDisabled()
    expect(within(sheet).queryByText(/Confirmation link/)).not.toBeInTheDocument()
    expect(within(sheet).queryByText(/Not offered/)).not.toBeInTheDocument()
  })

  it('no sentence about an empty list when there is something to choose', async () => {
    const sheet = await openSheet([UNSAFE, SAFE])

    expect(within(sheet).queryByText(/No reminder texts are set up yet/)).not.toBeInTheDocument()
    expect(within(sheet).getByRole('combobox')).toBeEnabled()
  })

  it('no templates at all says the same', async () => {
    const sheet = await openSheet([])

    expect(within(sheet).getByText(/No reminder texts are set up yet/)).toBeInTheDocument()
  })
})

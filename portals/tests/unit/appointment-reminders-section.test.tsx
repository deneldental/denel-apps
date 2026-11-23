/**
 * Settings → Scheduling → Appointment Reminders — walk problems P1-34 and P1-33.
 *
 * P1-34: "Edit SMS Template" read and wrote a `content` field the API does not have
 * (`reminder_templates.messageTemplate`), so the editor opened empty and a save changed only the
 * name.
 *
 * P1-33: a reminder stage fills only the free-form placeholders (first name, patient name, clinic
 * name, date, time), but the stage's template picker offered every template — and pre-selected the
 * first one, the confirmation-link text, whose `{doctor}` and `{url}` a reminder cannot fill: the
 * patient would get the braces. Such a template is now shown but cannot be chosen; a stage that
 * already uses one keeps it (nothing is re-pointed behind the administrator's back), flagged, and
 * cannot be saved until another template is chosen.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), patch: vi.fn() } }))
vi.mock('@/lib/actions/appointment-type-reminders', () => ({
  getAppointmentTypeReminders: vi.fn(),
  updateAppointmentTypeReminders: vi.fn(),
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { AppointmentRemindersSection } from '@/features/settings/components/appointment-reminders-section'
import {
  getAppointmentTypeReminders,
  updateAppointmentTypeReminders,
} from '@/lib/actions/appointment-type-reminders'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const REMINDER = {
  id: 't-reminder',
  name: 'Appointment — Reminder',
  key: 'appointment:reminder',
  messageTemplate:
    'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.',
  isActive: true,
  adminOnly: false,
}
const CONFIRM_LINK = {
  id: 't-confirm',
  name: 'Appointment — Confirmation link',
  key: 'appointment:confirm_link',
  messageTemplate:
    'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}',
  isActive: true,
  adminOnly: false,
}
/** No key, older spellings: every name is in the free-form set. */
const OWN = {
  id: 't-own',
  name: 'Our own reminder',
  key: null,
  messageTemplate: 'Hi {Patientname}, see you on {appointmentDate} at {appointmentTime}.',
  isActive: true,
  adminOnly: false,
}
// The API lists templates by name, so the confirmation link comes first.
const TEMPLATES = [CONFIRM_LINK, REMINDER, OWN]

const stage = (offsetHours: number, template: typeof REMINDER | typeof CONFIRM_LINK) => ({
  triggerType: 'before_appointment' as const,
  offsetHours,
  templateId: template.id,
  isActive: true,
  template,
})

let rules: ReturnType<typeof stage>[] = []

beforeEach(() => {
  rules = [stage(2, REMINDER)]
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url === '/api/reminder-templates'
      ? { success: true, data: TEMPLATES }
      : { success: false, error: `unexpected GET ${url}` }) as never)
  vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(getAppointmentTypeReminders).mockImplementation(
    async () => ({ success: true, data: rules }) as never
  )
  vi.mocked(updateAppointmentTypeReminders).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

/** The control next to a label in the open dialog (the dialog's labels sit beside their control). */
function controlBeside(label: string, role: 'combobox' | 'textbox'): HTMLElement {
  const dialog = screen.getByRole('dialog')
  const group = within(dialog).getByText(label).parentElement as HTMLElement
  return within(group).getByRole(role)
}

async function openTemplateEditor() {
  renderWithRouter(<AppointmentRemindersSection />)
  fireEvent.click(await screen.findByRole('button', { name: /Edit text/ }))
  await screen.findByRole('dialog')
}

describe('Edit SMS Template (P1-34)', () => {
  it("the template editor opens with the template's text", async () => {
    await openTemplateEditor()

    expect(controlBeside('Message Content', 'textbox')).toHaveValue(REMINDER.messageTemplate)
    expect(controlBeside('Template Name', 'textbox')).toHaveValue(REMINDER.name)
    // The help lists what a reminder fills: the registry's free-form set.
    const help = within(screen.getByRole('dialog')).getByText(/You can use/)
    for (const token of ['{firstName}', '{patientName}', '{clinicName}', '{date}', '{time}'])
      expect(help).toHaveTextContent(token)
    expect(help).not.toHaveTextContent('{Patientname}')
  })

  it("a text a reminder can't fill is not saved (fix round 1)", async () => {
    // The dialog edits the text of a stage's template, and a stage fills only the free-form set.
    await openTemplateEditor()
    fireEvent.change(controlBeside('Message Content', 'textbox'), {
      target: { value: 'Hi {firstName}, confirm with {doctor}: {url}' },
    })
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent(
      "A reminder can't fill {doctor} and {url}: the patient would see them typed out as they are. Use only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}."
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save Template' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).toMatch(/\{doctor\} and \{url\}/)
    expect(api.patch).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('a stored text a reminder cannot fill can still be renamed, its text unchanged', async () => {
    // The walk's 24-hour stage uses the confirmation-link text; the fix is to re-point the stage,
    // so renaming the template must not be blocked.
    rules = [stage(24, CONFIRM_LINK)]
    await openTemplateEditor()
    fireEvent.change(controlBeside('Template Name', 'textbox'), {
      target: { value: 'Confirmation link (manual)' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Template' }))

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/api/reminder-templates/t-confirm', {
        name: 'Confirmation link (manual)',
        messageTemplate: CONFIRM_LINK.messageTemplate,
      })
    )
  })

  it("the server's refusal is shown as it said it", async () => {
    await openTemplateEditor()
    const said =
      'This message cannot fill {Doctor}, so the patient would see {Doctor} typed out as it is; remove it, or use only the details this message can fill.'
    vi.mocked(api.patch).mockResolvedValue({ error: said } as never)
    fireEvent.change(controlBeside('Message Content', 'textbox'), {
      target: { value: 'Hi {firstName}, see you at {time}.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Template' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('saving sends messageTemplate', async () => {
    await openTemplateEditor()
    fireEvent.change(controlBeside('Message Content', 'textbox'), {
      target: { value: 'Hi {firstName}, see you at {time}.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save Template' }))

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/api/reminder-templates/t-reminder', {
        name: REMINDER.name,
        messageTemplate: 'Hi {firstName}, see you at {time}.',
      })
    )
  })
})

describe("the stage's template picker (P1-33)", () => {
  it('a template that needs {url} is not offered for a stage', async () => {
    renderWithRouter(<AppointmentRemindersSection />)
    await screen.findByText('Appointment — Reminder')
    fireEvent.click(screen.getByRole('button', { name: /Add Stage/ }))
    await screen.findByRole('dialog')

    // A new stage starts on the first template a reminder can fill, not the list's first.
    const picker = controlBeside('SMS Template', 'combobox')
    expect(picker).toHaveTextContent('Appointment — Reminder')

    fireEvent.click(picker)
    const confirmLink = await screen.findByRole('option', { name: /Confirmation link/ })
    expect(confirmLink).toHaveAttribute('aria-disabled', 'true')
    expect(confirmLink).toHaveTextContent("needs details a reminder can't fill")
    for (const name of [/Appointment — Reminder/, /Our own reminder/])
      expect(screen.getByRole('option', { name })).not.toHaveAttribute('aria-disabled', 'true')
  })

  it('a stage that already uses such a template keeps it, flagged, until another is chosen', async () => {
    rules = [stage(24, CONFIRM_LINK)]
    renderWithRouter(<AppointmentRemindersSection />)
    const row = (await screen.findByText('Appointment — Confirmation link')).closest(
      'tr'
    ) as HTMLElement
    expect(within(row).getByText(/needs details a reminder can't fill/)).toBeInTheDocument()

    fireEvent.click(within(row).getByRole('button', { name: 'Edit stage' }))
    await screen.findByRole('dialog')
    // Still the stage's template: nothing is re-pointed behind the administrator's back.
    const picker = controlBeside('SMS Template', 'combobox')
    expect(picker).toHaveTextContent('Appointment — Confirmation link')
    const notice = within(screen.getByRole('dialog')).getByRole('status')
    expect(notice).toHaveTextContent(
      "This template contains details a reminder can't fill: {name}, {doctor} and {url}. Choose another template, or the patient would see them typed out as they are."
    )
    expect(notice).not.toHaveTextContent(/brace/i)

    // Saved as it is, the patient would get the braces: refused.
    fireEvent.click(screen.getByRole('button', { name: 'Save Stage' }))
    expect(updateAppointmentTypeReminders).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/a reminder can't fill/))

    fireEvent.click(picker)
    fireEvent.click(await screen.findByRole('option', { name: /Appointment — Reminder/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save Stage' }))
    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({
            triggerType: 'before_appointment',
            offsetHours: 24,
            templateId: REMINDER.id,
          }),
        ],
      })
    )
  })
})

// Fix round 2, part B (review M2, M8, M10).
describe('Edit SMS Template — the text and the Save button', () => {
  it('the text is capped at 1000 characters, and its length is shown', async () => {
    await openTemplateEditor()
    const box = controlBeside('Message Content', 'textbox')
    expect(box).toHaveAttribute('maxLength', '1000')
    expect(
      within(screen.getByRole('dialog')).getByText(`${REMINDER.messageTemplate.length} / 1000`)
    ).toBeInTheDocument()
  })

  it('for a system template the hint lists only what a reminder AND its own message fill', async () => {
    rules = [stage(24, CONFIRM_LINK)]
    await openTemplateEditor()
    const help = within(screen.getByRole('dialog')).getByText(/You can use/)
    expect(help).toHaveTextContent('You can use: {patientName}, {clinicName}, {date}, {time}')
    expect(help).not.toHaveTextContent('{firstName}')
  })

  it("a stored text a reminder can't fill gets a calm note; changing it is refused", async () => {
    rules = [stage(24, CONFIRM_LINK)]
    await openTemplateEditor()
    const notice = within(screen.getByRole('dialog')).getByRole('status')
    expect(notice).toHaveTextContent(
      "A reminder can't fill {name}, {doctor} and {url} in this template, so a reminder stage that uses it would send them typed out as they are. This text is right for its own message: choose another template for the stage instead."
    )
    expect(within(notice).getByText(/A reminder can't fill/)).toHaveClass('text-amber-700')

    fireEvent.change(controlBeside('Message Content', 'textbox'), {
      target: { value: 'Hi {name}, see {doctor} at {date}: {url}' },
    })
    expect(notice).toHaveTextContent(
      "A reminder stage uses this template and can't fill {name}, {doctor} and {url}. Choose another template for that stage before changing this text."
    )
    // UX-25: a refusal reads at 4.5:1 (the readable error colour), not in the button red.
    const refusal = within(notice).getByText(/A reminder stage uses/)
    expect(refusal).toHaveClass('text-destructive-text')
    expect(refusal).not.toHaveClass('text-destructive')
    fireEvent.click(screen.getByRole('button', { name: 'Save Template' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('Save is disabled while the name or the text is empty, and while it saves', async () => {
    await openTemplateEditor()
    const save = screen.getByRole('button', { name: 'Save Template' })
    fireEvent.change(controlBeside('Template Name', 'textbox'), { target: { value: '  ' } })
    expect(save).toBeDisabled()
    expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent(
      'A template needs a name and a text before it can be saved.'
    )
    fireEvent.change(controlBeside('Template Name', 'textbox'), { target: { value: 'Reminder' } })
    expect(save).toBeEnabled()

    vi.mocked(api.patch).mockReturnValue(new Promise(() => {}) as never)
    fireEvent.click(save)
    const saving = await screen.findByRole('button', { name: 'Saving…' })
    expect(saving).toBeDisabled()
    fireEvent.click(saving)
    expect(api.patch).toHaveBeenCalledTimes(1)
  })
})

describe('Reminder Stages — when a load fails (M8)', () => {
  it('says the stages did not load, offers to try again, and allows no change meanwhile', async () => {
    vi.mocked(getAppointmentTypeReminders).mockResolvedValue({
      success: false,
      error: 'boom',
    } as never)
    renderWithRouter(<AppointmentRemindersSection />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The reminder stages could not be loaded.')
    expect(screen.queryByText(/No reminders are set up/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Add Stage/ })).toBeDisabled()

    vi.mocked(getAppointmentTypeReminders).mockImplementation(
      async () => ({ success: true, data: rules }) as never
    )
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Appointment — Reminder')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /Add Stage/ })).toBeEnabled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('when the templates did not load, the stages show but cannot be added, edited or deleted', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: false, error: 'boom' } as never)
    renderWithRouter(<AppointmentRemindersSection />)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The SMS templates could not be loaded.'
    )
    const row = (await screen.findByText('Appointment — Reminder')).closest('tr') as HTMLElement
    expect(within(row).getByRole('button', { name: 'Edit stage' })).toBeDisabled()
    expect(within(row).getByRole('button', { name: 'Delete stage' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Add Stage/ })).toBeDisabled()
  })
})

// ── Fix batch F1: the stage dialog and the stage table ─────────────────────────────────────────────

const HOURS_MESSAGE = 'Enter how many hours before the appointment to send it (1 to 720).'

async function openAddStage() {
  renderWithRouter(<AppointmentRemindersSection />)
  await screen.findByText('Appointment — Reminder')
  fireEvent.click(screen.getByRole('button', { name: /Add Stage/ }))
  return screen.findByRole('dialog')
}

// UX-1: a "Before Appointment" stage with no, zero or negative hours was saved ("Reminders updated
// successfully"), printed as "null hours before", and then never sent — the scheduler skips it.
describe('Add / Edit Reminder Stage — the hours (UX-1)', () => {
  it.each([
    ['empty', ''],
    ['zero', '0'],
    ['negative', '-5'],
    ['a fraction', '1.5'],
    // The server refuses more than 720 hours (30 days): the box says so before the save does.
    ['one over the most', '721'],
    ['far over the most', '100000'],
  ])('%s: Save Stage is disabled, nothing is saved, and the message says what to enter', async (_name, value) => {
    const dialog = await openAddStage()
    const hours = within(dialog).getByLabelText('Hours Before')
    const save = within(dialog).getByRole('button', { name: 'Save Stage' })
    // 24 is fine: no complaint.
    expect(hours).toHaveValue(24)
    expect(save).toBeEnabled()
    expect(within(dialog).queryByText(HOURS_MESSAGE)).not.toBeInTheDocument()

    fireEvent.change(hours, { target: { value } })

    expect(save).toBeDisabled()
    const message = within(dialog).getByText(HOURS_MESSAGE)
    // The message sits in a live region that is always on the page, and the box points to it.
    const region = message.closest('[aria-live]')
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(hours.getAttribute('aria-describedby')?.split(' ')).toContain(region?.id)
    expect(hours).toHaveAttribute('aria-invalid', 'true')
    fireEvent.click(save)
    expect(updateAppointmentTypeReminders).not.toHaveBeenCalled()
  })

  it('the region exists before anything is wrong, so a screen reader hears it appear', async () => {
    const dialog = await openAddStage()
    const hours = within(dialog).getByLabelText('Hours Before')
    const ids = hours.getAttribute('aria-describedby')?.split(' ') ?? []
    const region = ids
      .map((id) => document.getElementById(id))
      .find((el) => el?.hasAttribute('aria-live'))
    expect(region).toBeTruthy()
    expect(region).toBeEmptyDOMElement()
  })

  it('a whole number of hours saves, and the message goes as soon as the box is right', async () => {
    const dialog = await openAddStage()
    const hours = within(dialog).getByLabelText('Hours Before')
    fireEvent.change(hours, { target: { value: '' } })
    expect(within(dialog).getByText(HOURS_MESSAGE)).toBeInTheDocument()

    fireEvent.change(hours, { target: { value: '1' } })
    expect(within(dialog).queryByText(HOURS_MESSAGE)).not.toBeInTheDocument()
    expect(hours).not.toHaveAttribute('aria-invalid')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({ offsetHours: 2 }),
          expect.objectContaining({
            triggerType: 'before_appointment',
            offsetHours: 1,
            templateId: REMINDER.id,
          }),
        ],
      })
    )
  })

  it('720 hours, the most the server accepts, is saved as it is', async () => {
    const dialog = await openAddStage()
    const hours = within(dialog).getByLabelText('Hours Before')
    expect(hours).toHaveAttribute('max', '720')

    fireEvent.change(hours, { target: { value: '720' } })
    expect(within(dialog).queryByText(HOURS_MESSAGE)).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({ offsetHours: 2 }),
          expect.objectContaining({ triggerType: 'before_appointment', offsetHours: 720 }),
        ],
      })
    )
  })

  it('an on-booking stage has no hours to check', async () => {
    const dialog = await openAddStage()
    fireEvent.change(within(dialog).getByLabelText('Hours Before'), { target: { value: '' } })
    expect(within(dialog).getByRole('button', { name: 'Save Stage' })).toBeDisabled()

    fireEvent.click(within(dialog).getByRole('combobox', { name: 'Trigger Type' }))
    fireEvent.click(await screen.findByRole('option', { name: 'On Booking (Immediate)' }))

    expect(within(dialog).queryByLabelText('Hours Before')).not.toBeInTheDocument()
    expect(within(dialog).queryByText(HOURS_MESSAGE)).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Save Stage' })).toBeEnabled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))
    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({ offsetHours: 2 }),
          expect.objectContaining({ triggerType: 'on_booking', offsetHours: null }),
        ],
      })
    )
  })

  it('the table says "1 hour before" and "24 hours before", never "null hours before"', async () => {
    rules = [
      stage(1, REMINDER),
      stage(24, REMINDER),
      { ...stage(1, REMINDER), offsetHours: null as never },
    ]
    renderWithRouter(<AppointmentRemindersSection />)

    expect(await screen.findByText('1 hour before')).toBeInTheDocument()
    expect(screen.getByText('24 hours before')).toBeInTheDocument()
    // A stage that was saved with no time says it is never sent.
    expect(screen.getByText('Time not set - never sent')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/null hours/)
    expect(document.body).not.toHaveTextContent(/1 hours before/)
  })

  it('editing a stage with no time opens with an empty box and the message', async () => {
    rules = [{ ...stage(1, REMINDER), offsetHours: null as never }]
    renderWithRouter(<AppointmentRemindersSection />)
    const row = (await screen.findByText('Appointment — Reminder')).closest('tr') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Edit stage' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Hours Before')).toHaveValue(null)
    expect(within(dialog).getByText(HOURS_MESSAGE)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Save Stage' })).toBeDisabled()
  })
})

// Batch B2, phase 2, 3-20 (portal half): every save wrote `isActive: true`, so editing a stage that
// had been switched off turned it back on, and patients started getting a reminder the clinic had
// stopped. The edited stage keeps its own switch; a stage added now is on.
describe('Editing a stage keeps its on/off switch (3-20)', () => {
  const OFF = { ...stage(24, REMINDER), isActive: false }

  async function openEdit(index = 0) {
    renderWithRouter(<AppointmentRemindersSection />)
    // (two stages may use the same template, so wait for the table, not for a name in it)
    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    fireEvent.click(within(rows[index]).getByRole('button', { name: 'Edit stage' }))
    return screen.findByRole('dialog')
  }

  it('a switched-off stage stays off when its hours are changed', async () => {
    rules = [OFF]
    const dialog = await openEdit()
    fireEvent.change(within(dialog).getByLabelText('Hours Before'), { target: { value: '12' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({
            triggerType: 'before_appointment',
            offsetHours: 12,
            templateId: REMINDER.id,
            isActive: false,
          }),
        ],
      })
    )
  })

  it('a switched-off stage stays off when saved as it is', async () => {
    rules = [OFF]
    const dialog = await openEdit()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [expect.objectContaining({ offsetHours: 24, isActive: false })],
      })
    )
  })

  it('a stage that is on stays on', async () => {
    rules = [stage(24, REMINDER)]
    const dialog = await openEdit()
    fireEvent.change(within(dialog).getByLabelText('Hours Before'), { target: { value: '6' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [expect.objectContaining({ offsetHours: 6, isActive: true })],
      })
    )
  })

  it('editing one stage leaves the others as they were, on or off', async () => {
    rules = [OFF, stage(2, REMINDER)]
    const dialog = await openEdit(1)
    fireEvent.change(within(dialog).getByLabelText('Hours Before'), { target: { value: '3' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({ offsetHours: 24, isActive: false }),
          expect.objectContaining({ offsetHours: 3, isActive: true }),
        ],
      })
    )
  })

  it('a stage added beside a switched-off one is on, and the switched-off one stays off', async () => {
    rules = [OFF]
    const dialog = await openAddStage()
    fireEvent.change(within(dialog).getByLabelText('Hours Before'), { target: { value: '5' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', {
        reminders: [
          expect.objectContaining({ offsetHours: 24, isActive: false }),
          expect.objectContaining({ offsetHours: 5, isActive: true }),
        ],
      })
    )
  })
})

// UX-2: four controls had no accessible name (the Label had no htmlFor).
describe('the stage controls have names (UX-2)', () => {
  it('Appointment Type, Trigger Type, Hours Before and SMS Template are all labelled', async () => {
    renderWithRouter(<AppointmentRemindersSection />)
    await screen.findByText('Appointment — Reminder')
    expect(screen.getByRole('combobox', { name: 'Appointment Type' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Add Stage/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('combobox', { name: 'Trigger Type' })).toBeInTheDocument()
    expect(within(dialog).getByRole('spinbutton', { name: 'Hours Before' })).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: 'SMS Template' })).toBeInTheDocument()
  })
})

// UX-3: the red bin deleted a patient-facing reminder at once, and saves could overlap (every save
// REPLACES all of the type's stages with the list on screen).
describe('Deleting a stage (UX-3)', () => {
  async function pressDelete() {
    rules = [stage(24, REMINDER)]
    renderWithRouter(<AppointmentRemindersSection />)
    const row = (await screen.findByText('Appointment — Reminder')).closest('tr') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete stage' }))
    return screen.findByRole('dialog')
  }

  it('asks first, names the stage and says what happens — and deletes only when confirmed', async () => {
    const dialog = await pressDelete()
    expect(dialog).toHaveTextContent('Delete the 24-hours-before reminder?')
    expect(dialog).toHaveTextContent(
      'Patients will stop getting it. You can add it again with Add Stage.'
    )
    expect(updateAppointmentTypeReminders).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete stage' }))

    await waitFor(() =>
      expect(updateAppointmentTypeReminders).toHaveBeenCalledWith('default', { reminders: [] })
    )
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Reminders updated successfully')
    )
  })

  it('Cancel keeps the stage and saves nothing', async () => {
    const dialog = await pressDelete()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(updateAppointmentTypeReminders).not.toHaveBeenCalled()
    expect(screen.getByText('24 hours before')).toBeInTheDocument()
  })
})

describe('while the reminders are saved or refreshed (UX-3)', () => {
  it('every stage control is disabled and the screen says why', async () => {
    rules = [stage(24, REMINDER)]
    vi.mocked(updateAppointmentTypeReminders).mockReturnValue(new Promise(() => {}) as never)
    const dialog = await openAddStage()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    expect(await screen.findByText('Saving the reminders…')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /Add Stage/ })).toBeDisabled())
    const row = screen.getByText('Appointment — Reminder').closest('tr') as HTMLElement
    expect(within(row).getByRole('button', { name: 'Edit stage' })).toBeDisabled()
    expect(within(row).getByRole('button', { name: 'Delete stage' })).toBeDisabled()
  })

  it('stays locked while the list is read again after a save', async () => {
    rules = [stage(24, REMINDER)]
    const dialog = await openAddStage()
    let release: (value: unknown) => void = () => {}
    vi.mocked(getAppointmentTypeReminders).mockImplementation(
      () => new Promise((resolve) => (release = resolve)) as never
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Stage' }))

    expect(await screen.findByText('Updating the list…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Add Stage/ })).toBeDisabled()
    const row = screen.getByText('Appointment — Reminder').closest('tr') as HTMLElement
    expect(within(row).getByRole('button', { name: 'Delete stage' })).toBeDisabled()

    release({ success: true, data: rules })
    await waitFor(() => expect(screen.getByRole('button', { name: /Add Stage/ })).toBeEnabled())
    expect(screen.queryByText('Updating the list…')).not.toBeInTheDocument()
  })
})

// UX-5: the reason a template is not offered must be readable and reachable.
describe('the stage dialog says which templates are not offered (UX-5)', () => {
  it('names them under the picker, and the picker points to that note', async () => {
    const dialog = await openAddStage()
    const note = within(dialog).getByText(/Not offered:/)
    expect(note).toHaveTextContent(
      "Not offered: “Appointment — Confirmation link” — it needs details this message can't fill."
    )
    expect(controlBeside('SMS Template', 'combobox')).toHaveAttribute('aria-describedby', note.id)
  })
})

// UX-30: two pencils, developer words, a thin empty state.
describe('the stage table speaks plainly (UX-30)', () => {
  it('has When / Send / Message columns and an "Edit text" button instead of a second pencil', async () => {
    renderWithRouter(<AppointmentRemindersSection />)
    const table = await screen.findByRole('table')

    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent)
    ).toEqual(['When', 'Send', 'Message', 'Actions'])
    const editText = within(table).getByRole('button', { name: /Edit text/ })
    expect(editText).toHaveTextContent('Edit text')
    expect(table.querySelector('[title="Edit Template text"]')).toBeNull()
  })

  it('an empty list says patients get no appointment texts, and what to do', async () => {
    rules = []
    renderWithRouter(<AppointmentRemindersSection />)

    expect(
      await screen.findByText(
        "No reminders are set up, so patients won't get appointment texts. Use Add Stage to create one."
      )
    ).toBeInTheDocument()
  })

  it('the card describes the stages without "rules" or "overrides"', async () => {
    renderWithRouter(<AppointmentRemindersSection />)
    await screen.findByRole('table')

    expect(
      screen.getByText(
        'These reminders apply to every appointment type that has no reminders of its own.'
      )
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/overrid|Interval/i)
  })
})

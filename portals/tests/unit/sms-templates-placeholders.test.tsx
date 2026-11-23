/**
 * CRM → SMS Templates — honest placeholders (walk problems P1-12 / P1-13).
 *
 * The page promised the same four placeholders ({firstName}, {date}, {time}, {clinicName}) for every
 * template, but each message's sender fills its own set: the payment text knows the amount and the
 * balance and not the date, the welcome text the patient's ID. A placeholder the sender cannot fill
 * reaches the patient as typed, braces and all. Each template now lists its own placeholders (from
 * the registry in @denel/utils), the preview fills them, and the editor says which ones the message
 * cannot fill. A keyed template is sent by a known sender, so such a text is not saved; a template
 * with no key only warns.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({
    permissions: {},
    menuItems: [],
    isAdmin: true,
    roleId: 'admin',
    roleName: 'Administrator',
    isLoading: false,
    error: null,
    hasPermission: () => true,
    canAccess: () => true,
    refetch: async () => {},
  }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))

import { toast } from 'sonner'
import SmsTemplatesPage from '@/features/crm/pages/sms-templates'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const template = (id: string, name: string, key: string | null, messageTemplate: string) => ({
  id,
  name,
  key,
  messageTemplate,
  isActive: true,
  adminOnly: false,
  createdAt: '2026-10-01T00:00:00.000Z',
})

/** As migration 0173 shipped it: the first spellings. */
const WITH_BALANCE = template(
  't-balance',
  'Payment — With balance',
  'payment:with_balance',
  'Dear {Patientname}, thank you for your payment of GHS {amount} for {treatmenttypes}. Your current balance is GHS {balance}. Thank you!'
)
const SCHEDULED = template(
  't-scheduled',
  'Appointment — Scheduled/Updated',
  'appointment:scheduled',
  'Dear {patientName}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time'
)
const OWN = template(
  't-own',
  'Holiday greeting',
  null,
  'Happy holidays {firstName}, from all of us at {clinicName}!'
)

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (url: string) =>
    url === '/api/reminder-templates'
      ? { success: true, data: [SCHEDULED, OWN, WITH_BALANCE] }
      : { success: false, error: `unexpected GET ${url}` }) as never)
  vi.mocked(api.patch).mockResolvedValue({ success: true, data: {} } as never)
})
afterEach(() => vi.resetAllMocks())

/** A template's card on the page. */
async function card(name: string): Promise<HTMLElement> {
  const title = await screen.findByText(name)
  return title.closest('.rounded-xl') as HTMLElement
}

async function openEditor(name: string): Promise<HTMLElement> {
  renderWithRouter(<SmsTemplatesPage />)
  fireEvent.click(within(await card(name)).getByRole('button', { name: 'Edit' }))
  return screen.findByRole('dialog')
}

describe('CRM → SMS Templates', () => {
  it("shows a template's own placeholders", async () => {
    renderWithRouter(<SmsTemplatesPage />)

    const balance = await card('Payment — With balance')
    expect(within(balance).getByText(/You can use/)).toBeInTheDocument()
    for (const token of ['{patientName}', '{amount}', '{treatmentTypes}', '{balance}'])
      expect(within(balance).getByText(token)).toBeInTheDocument()
    expect(within(balance).queryByText('{firstName}')).not.toBeInTheDocument()
    expect(within(balance).queryByText('{date}')).not.toBeInTheDocument()
    // The preview fills them, whatever their capitals.
    expect(
      within(balance).getByText(
        'Dear Ama Mensah, thank you for your payment of GHS 450.00 for Scaling and Polishing. Your current balance is GHS 1,200.00. Thank you!'
      )
    ).toBeInTheDocument()

    // A template with no key gets the free-form set.
    const own = await card('Holiday greeting')
    for (const token of ['{firstName}', '{patientName}', '{clinicName}', '{date}', '{time}'])
      expect(within(own).getByText(token)).toBeInTheDocument()
    expect(within(own).queryByText('{balance}')).not.toBeInTheDocument()

    // The header no longer promises one list for every template.
    const header = screen.getByRole('heading', { name: 'SMS Templates' }).parentElement
    expect(header).not.toHaveTextContent('{firstName}')
  })

  // Batch B2, 3-11: the text of a flexible plan is a template of its own, seeded by migration 0239.
  // The page lists it like any other system text, with the details its sender fills — and not the
  // instalment ones, which a flexible plan does not have.
  it('lists the flexible payment plan text, with its own details and no instalment ones', async () => {
    const flexible = template(
      't-flexible',
      'Payment Plan — Created (flexible)',
      'payment:plan_flexible',
      'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.'
    )
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url === '/api/reminder-templates'
        ? { success: true, data: [flexible] }
        : { success: false, error: `unexpected GET ${url}` }) as never)
    renderWithRouter(<SmsTemplatesPage />)

    const plan = await card('Payment Plan — Created (flexible)')
    for (const token of ['{patientName}', '{clinicName}', '{total}', '{treatmentTypes}'])
      expect(within(plan).getByText(token)).toBeInTheDocument()
    for (const token of ['{installments}', '{perInstallment}'])
      expect(within(plan).queryByText(token)).not.toBeInTheDocument()
    // Its preview fills every detail: nothing is left in braces.
    expect(
      within(plan).getByText(
        'Dear Ama Mensah, a payment plan of GHS 2,000.00 has been set up for your treatment (Scaling and Polishing). You can pay in amounts that suit you until the full amount is cleared.'
      )
    ).toBeInTheDocument()
    // A system text is sent by a sender the page knows: it says so.
    expect(within(plan).getByText('System')).toBeInTheDocument()
  })

  it('refuses to save a keyed template that uses a placeholder it cannot fill', async () => {
    const dialog = await openEditor('Appointment — Scheduled/Updated')
    fireEvent.change(within(dialog).getByLabelText('Message'), {
      target: { value: 'Dear {patientName}, you see {Doctor} on {date}: {url}' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))

    // Its sender is known, so the text would reach the patient as typed: not saved.
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(api.patch).not.toHaveBeenCalled()
    const said = String(vi.mocked(toast.error).mock.calls[0][0])
    expect(said).toContain('{Doctor} and {url}')
    expect(said).toMatch(/the patient would see them typed out as they are/)

    // The editor stays open, names (as typed) what the message cannot fill, and lists its own.
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'This message cannot fill {Doctor} and {url}'
    )
    for (const token of ['{patientName}', '{date}', '{time}'])
      expect(within(dialog).getByText(token)).toBeInTheDocument()
    expect(within(dialog).queryByText('{doctor}')).not.toBeInTheDocument()
  })

  it('only warns for a free-form template', async () => {
    const dialog = await openEditor('Holiday greeting')
    const text = 'Hi {firstName}, Dr {doctor} says happy holidays!'
    fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: text } })
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      '{doctor} is not one of the details listed under the message'
    )

    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/api/reminder-templates/t-own', {
        name: 'Holiday greeting',
        messageTemplate: text,
        adminOnly: false,
      })
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("shows the server's sentence when it refuses a free-form template a reminder stage uses", async () => {
    // A template with no key only warns here, but when a stage uses it the server refuses
    // (PATCH /api/reminder-templates/:id fills in only what a reminder can fill): the page says
    // exactly what the server said and keeps the editor open.
    const said =
      'A reminder stage (active or not) uses this template, and a reminder fills only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}, so the patient would see {url} typed out as it is — remove it, or choose another template for that stage in Scheduling → Appointment Reminders.'
    vi.mocked(api.patch).mockResolvedValue({ success: false, error: said } as never)
    const dialog = await openEditor('Holiday greeting')
    fireEvent.change(within(dialog).getByLabelText('Message'), {
      target: { value: 'Hi {firstName}, confirm here: {url}' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said))
    expect(api.patch).toHaveBeenCalledTimes(1)
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

// Fix round 2, part B (review M3, M12, M10).
describe('CRM → SMS Templates — stored texts, suggestions, the clinic name', () => {
  /** A system text edited, before this screen listed its details, with ones it can't fill. */
  const BROKEN = template(
    't-broken',
    'Payment — Confirmation',
    'payment:confirmation',
    'Dear {firstName}, we received GHS {amount} on {date}.'
  )

  function withTemplates(...rows: Array<ReturnType<typeof template>>) {
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url === '/api/reminder-templates'
        ? { success: true, data: rows }
        : { success: false, error: `unexpected GET ${url}` }) as never)
  }

  it("flags a stored system text on its card when its message can't fill what it uses", async () => {
    withTemplates(BROKEN, OWN)
    renderWithRouter(<SmsTemplatesPage />)

    expect(
      within(await card('Payment — Confirmation')).getByText(
        "uses {firstName} and {date} this message can't fill"
      )
    ).toBeInTheDocument()
    // A template with no key is not flagged on its card (it is only checked in the editor).
    expect(within(await card('Holiday greeting')).queryByText(/this message can't fill/)).toBeNull()
  })

  it('a rename of such a template saves; only a changed text is refused', async () => {
    withTemplates(BROKEN)
    const dialog = await openEditor('Payment — Confirmation')
    // Its stored text gets a calm note, not a refusal.
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      "This message can't fill {firstName} and {date}: patients see them typed out as they are today."
    )

    fireEvent.change(within(dialog).getByLabelText('Template name'), {
      target: { value: 'Payment — Thank you' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/api/reminder-templates/t-broken', {
        name: 'Payment — Thank you',
        messageTemplate: BROKEN.messageTemplate,
        adminOnly: false,
      })
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('the suggestions say what they really are', async () => {
    withTemplates(OWN)
    renderWithRouter(<SmsTemplatesPage />)
    await card('Holiday greeting')

    expect(screen.queryByText(/sent automatically/i)).not.toBeInTheDocument()
    expect(
      screen.getByText(/To change the text sent on registration, edit Patient — Welcome\./)
    ).toBeInTheDocument()
    // "Appointment — Reminder" ships with the system: no second "Appointment Reminder" is offered.
    expect(screen.queryByText('Appointment Reminder')).not.toBeInTheDocument()
  })

  it("previews the clinic's name as its Short name in Clinic Info", async () => {
    withTemplates(OWN)
    renderWithRouter(<SmsTemplatesPage />)
    expect(
      within(await card('Holiday greeting')).getByText(
        'Happy holidays Ama, from all of us at Smile Dental!'
      )
    ).toBeInTheDocument()
  })
})

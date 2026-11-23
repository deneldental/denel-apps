/**
 * Scheduling → Reminders → Scheduled messages: the per-row "Send" (final review R3a-01, R3a-06, R2-1).
 *
 * "Send" opened the SMS composer without an audience builder, and in that mode the sheet sent
 * nothing: it toasted "SMS queued to Ama Mensah", the page marked the row Sent and disabled its
 * button, and no text existed. It also marked EVERY pending row with the patient's name, so two
 * patients called Ama were both turned green. Now the row carries the number and the patient, the
 * composer sends to that one recipient through `POST /api/sms/send`, shows what the server says
 * (a failure keeps the sheet open and the row pending; patients the server left out are said), and
 * only the row that was sent, found by its id, is marked.
 *
 * The page and the composer sheet are real; the network, the queries behind the Activities tab and
 * the permission read are stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn() },
}))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ hasPermission: () => true, isLoading: false }),
}))
vi.mock('@/features/dashboard/components/action-items-card', () => ({
  ActionItemsCard: () => null,
}))
vi.mock('@/features/dashboard/hooks/use-action-items', () => ({
  fetchActionItems: vi.fn(async () => null),
}))
vi.mock('@/lib/actions/dashboard', () => ({
  getBirthdaysAndFollowups: vi.fn(async () => ({ birthdays: [], followups: [] })),
}))
vi.mock('@/lib/actions/payment-plans', () => ({ getOverduePaymentPlans: vi.fn(async () => []) }))
vi.mock('@/lib/actions/sms', () => ({ sendSMS: vi.fn() }))
vi.mock('@/lib/actions/crm', () => ({
  getCrmRecareDue: vi.fn(),
  getCrmFollowUps: vi.fn(),
  getCrmBirthdays: vi.fn(),
  getAdTemplates: vi.fn(async () => ({ success: true, data: [] })),
  resolveAudience: vi.fn(),
}))

import { toast } from 'sonner'
import ScheduledRemindersPage from '@/features/appointments/pages/reminders'
import { getCrmBirthdays, getCrmFollowUps, getCrmRecareDue } from '@/lib/actions/crm'
import { sendSMS } from '@/lib/actions/sms'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

type Entry = {
  id: string
  patientId: string
  patientName: string
  phone: string
  context: string
  dueAt: string | null
  status: 'pending' | 'sent' | 'dismissed'
}
const entry = (over: Partial<Entry>): Entry => ({
  id: 'e-1',
  patientId: 'p-1',
  patientName: 'Ama Mensah',
  phone: '0240000001',
  context: 'Recare due 12 Nov 2026',
  dueAt: '2026-11-12T10:00:00Z',
  status: 'pending',
  ...over,
})

function stubReads(opts: {
  recare?: Entry[]
  followUps?: Entry[]
  birthdays?: Entry[]
  reminders?: unknown[]
}) {
  vi.mocked(getCrmRecareDue).mockResolvedValue({ success: true, data: opts.recare ?? [] } as never)
  vi.mocked(getCrmFollowUps).mockResolvedValue({
    success: true,
    data: opts.followUps ?? [],
  } as never)
  vi.mocked(getCrmBirthdays).mockResolvedValue({
    success: true,
    data: opts.birthdays ?? [],
  } as never)
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.startsWith('/api/scheduled-reminders'))
      return { success: true, data: opts.reminders ?? [] }
    if (url.startsWith('/api/reminder-templates')) return { success: true, data: [] }
    return { success: false, error: `unexpected GET ${url}` }
  }) as never)
}

beforeEach(() => {
  vi.mocked(sendSMS).mockResolvedValue({
    success: true,
    accepted: 1,
    skippedDoNotContact: 0,
  } as never)
})
afterEach(() => vi.resetAllMocks())

/** Open the "Scheduled messages" tab, where the rows are. */
async function openMessages() {
  renderWithRouter(<ScheduledRemindersPage />)
  const tab = await screen.findByRole('tab', { name: 'Scheduled messages' })
  fireEvent.mouseDown(tab, { button: 0 })
  fireEvent.click(tab)
  await screen.findAllByRole('row')
}

// `hidden: true`: while the sheet is open, the page behind it is aria-hidden, and the rows are still
// the thing under test.
const rowOf = (name: string, nth = 0) =>
  screen.getAllByRole('row', { hidden: true }).filter((r) => within(r).queryByText(name))[nth]

const sendButtonOf = (name: string, nth = 0) =>
  within(rowOf(name, nth)).getByRole('button', { name: /^Send$/, hidden: true })

const sheet = () => screen.findByRole('dialog', { name: /Send SMS/ })

async function pressSendSms() {
  const dialog = await sheet()
  fireEvent.click(within(dialog).getByRole('button', { name: 'Send SMS' }))
  return dialog
}

describe('a row’s Send really sends, to that row’s number', () => {
  it('calls /api/sms/send once, for the one recipient, and marks only that row sent', async () => {
    stubReads({
      recare: [
        entry({}),
        entry({ id: 'e-2', patientId: 'p-2', patientName: 'Kofi Boateng', phone: '0240000002' }),
      ],
    })
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah'))
    const dialog = await sheet()
    const message = (within(dialog).getByLabelText('Message') as HTMLTextAreaElement).value
    await pressSendSms()

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    expect(sendSMS).toHaveBeenCalledWith(
      [{ phone: '0240000001', message, patientId: 'p-1', patientName: 'Ama Mensah' }],
      undefined,
      'bulk'
    )
    await waitFor(() => expect(within(rowOf('Ama Mensah')).getByText('sent')).toBeInTheDocument())
    expect(sendButtonOf('Ama Mensah')).toBeDisabled()
    // The other patient's row is untouched.
    expect(within(rowOf('Kofi Boateng')).getByText('pending')).toBeInTheDocument()
    expect(sendButtonOf('Kofi Boateng')).toBeEnabled()
    expect(toast.success).toHaveBeenCalledWith('SMS queued to Ama Mensah')
  })

  it('sends the text the person edited, trimmed', async () => {
    stubReads({ recare: [entry({})] })
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah'))
    const dialog = await sheet()
    fireEvent.change(within(dialog).getByLabelText('Message'), {
      target: { value: '  Hello Ama, see you Monday  ' },
    })
    await pressSendSms()

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendSMS).mock.calls[0][0][0]).toMatchObject({
      message: 'Hello Ama, see you Monday',
    })
  })

  it('a child is reached through the number the row carries (the guardian’s)', async () => {
    stubReads({
      followUps: [
        entry({ id: 'f-1', patientName: 'Kojo (child)', phone: '0200000002', patientId: 'p-9' }),
      ],
    })
    await openMessages()

    fireEvent.click(sendButtonOf('Kojo (child)'))
    await pressSendSms()

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendSMS).mock.calls[0][0][0]).toMatchObject({
      phone: '0200000002',
      patientId: 'p-9',
    })
  })

  it('two patients with the same name: only the row that was sent turns sent', async () => {
    stubReads({
      recare: [
        entry({ id: 'e-1', patientId: 'p-1', phone: '0240000001' }),
        entry({ id: 'e-2', patientId: 'p-2', phone: '0240000009' }),
      ],
    })
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah', 1))
    await pressSendSms()

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendSMS).mock.calls[0][0][0]).toMatchObject({
      phone: '0240000009',
      patientId: 'p-2',
    })
    await waitFor(() =>
      expect(within(rowOf('Ama Mensah', 1)).getByText('sent')).toBeInTheDocument()
    )
    expect(within(rowOf('Ama Mensah', 0)).getByText('pending')).toBeInTheDocument()
    expect(sendButtonOf('Ama Mensah', 0)).toBeEnabled()
  })
})

describe('what goes wrong is said, and nothing is marked', () => {
  it('a failure shows the server’s sentence, keeps the sheet open and the row pending', async () => {
    stubReads({ recare: [entry({})] })
    vi.mocked(sendSMS).mockResolvedValue({
      success: false,
      error: 'The sender name is not valid.',
    } as never)
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah'))
    await pressSendSms()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The sender name is not valid.'))
    expect(screen.getByRole('dialog', { name: /Send SMS/ })).toBeInTheDocument()
    expect(within(rowOf('Ama Mensah')).getByText('pending')).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a row with no phone number says so, opens nothing and sends nothing', async () => {
    stubReads({ recare: [entry({ phone: '' })] })
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah'))

    expect(toast.error).toHaveBeenCalledWith('This patient has no phone number.')
    expect(screen.queryByRole('dialog', { name: /Send SMS/ })).not.toBeInTheDocument()
    expect(sendSMS).not.toHaveBeenCalled()
    expect(within(rowOf('Ama Mensah')).getByText('pending')).toBeInTheDocument()
  })

  it('a queued reminder is sent by the scheduler at its time, so Send does not text it by hand', async () => {
    stubReads({
      reminders: [
        {
          id: 'r-1',
          name: 'Ama Mensah — Appointment reminder',
          status: 'pending',
          scheduledAt: '2026-11-12T10:00:00Z',
          messageTemplate: 'Hello {firstName}',
          patient: { id: 'p-1', name: 'Ama Mensah', patientId: 'P-001' },
          template: { id: 't-1', name: 'Appointment — Reminder' },
        },
      ],
    })
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah'))

    expect(toast.info).toHaveBeenCalledWith(
      'This reminder is sent automatically at its scheduled time.'
    )
    expect(sendSMS).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: /Send SMS/ })).not.toBeInTheDocument()
    expect(within(rowOf('Ama Mensah')).getByText('pending')).toBeInTheDocument()
  })
})

describe('what the server did with the batch is what the screen says (R2-1)', () => {
  it('everyone opted out: "Nothing was sent", the row stays pending and is not marked', async () => {
    stubReads({ recare: [entry({})] })
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      status: 'skipped',
      accepted: 0,
      skippedDoNotContact: 1,
      message: 'Nothing was sent: every patient in this batch has opted out of messages',
    } as never)
    await openMessages()

    fireEvent.click(sendButtonOf('Ama Mensah'))
    await pressSendSms()

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Nothing was sent: every patient in this batch has opted out of messages'
      )
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(within(rowOf('Ama Mensah')).getByText('pending')).toBeInTheDocument()
  })
})

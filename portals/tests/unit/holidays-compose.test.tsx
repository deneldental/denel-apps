/**
 * CRM → Holidays: the holiday message sent to every patient (Task 4.4 fix round 2, part B; review
 * I5 and M4).
 *
 * The page filled a chosen template once, for everybody, the moment it was picked: `{firstName}`
 * became "there" for every patient, and `{clinicName}` became a build-time setting (the long name),
 * which was also sent as the SENDER name. It now keeps the template's details in the message and
 * fills them for each patient when sending — with the same rule as Bulk SMS (first name, full
 * name, the clinic's Short name; any capitals; `{x}` or `{{x}}`) — sends no sender of its own (the
 * clinic's sender name is the Hubtel page's, P1-06), and names anything else the message uses
 * instead of sending it to every patient as typed.
 *
 * Fix batch F1 (UX-7, UX-31, UX-5, 3-6): the question before sending says how many patients and
 * what sending does, with a singular ("1 patient", not "to 1 patients"); patients who asked not to be
 * contacted are left out; the counter says about how many texts, like Bulk; the refresh button has a
 * name; the template name goes once the text is edited; the templates not offered are named under
 * the picker.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
const confirmSpy = vi.hoisted(() => vi.fn())
vi.mock('@/shared/hooks/use-confirm', () => ({
  useConfirm: () => ({ confirm: confirmSpy, confirmDialog: null }),
}))

import { toast } from 'sonner'
import HolidaysPage from '@/features/crm/pages/holidays'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const GREETING = {
  id: 't-greeting',
  name: 'Holiday greeting',
  messageTemplate: 'Happy holidays {firstName}, from all of us at {ClinicName}!',
  isActive: true,
}
const REMINDER = {
  id: 't-reminder',
  name: 'Appointment — Reminder',
  messageTemplate: 'Hello {patientName}, your appointment is on {date} at {time}.',
  isActive: true,
}

type PatientRow = {
  id: string
  name: string
  phone?: string
  isChild?: boolean
  guardianPhone?: string
  doNotContact?: boolean
}
const AMA: PatientRow = { id: 'p1', name: 'Ama Mensah', phone: '0240000001' }
const KOFI: PatientRow = { id: 'p2', name: 'Kofi Boateng', phone: '0240000002' }
let patients: PatientRow[] = []

beforeEach(() => {
  patients = [AMA, KOFI]
  confirmSpy.mockResolvedValue(true)
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url.startsWith('/api/reminder-templates'))
      return { success: true, data: [GREETING, REMINDER] }
    if (url.startsWith('/api/sms/messages')) return { success: true, data: [] }
    if (url.startsWith('/api/patients')) return { success: true, data: patients }
    return { success: false, error: `unexpected GET ${url}` }
  }) as never)
  vi.mocked(api.post).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

const messageBox = () => screen.getByLabelText('Message')
const sendButton = () => screen.getByRole('button', { name: /send to all patients/i })

async function pick(name: RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name: 'Template' }))
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('CRM → Holidays', () => {
  it('a chosen template keeps its details, filled for each patient when it is sent', async () => {
    renderWithRouter(<HolidaysPage />)
    await pick(/Holiday greeting/)
    expect(messageBox()).toHaveValue(GREETING.messageTemplate)

    fireEvent.click(sendButton())

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const [url, body] = vi.mocked(api.post).mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/api/sms/send')
    expect(body).toEqual({
      recipients: [
        {
          phone: '0240000001',
          message: 'Happy holidays Ama, from all of us at Smile Dental!',
          patientId: 'p1',
        },
        {
          phone: '0240000002',
          message: 'Happy holidays Kofi, from all of us at Smile Dental!',
          patientId: 'p2',
        },
      ],
      type: 'bulk',
    })
  })

  it("names a detail it can't fill and does not send the message to every patient", async () => {
    renderWithRouter(<HolidaysPage />)
    const notice = screen.getByRole('status')
    expect(notice).toHaveTextContent('')

    fireEvent.change(messageBox(), { target: { value: 'We are closed on {date}, {firstName}.' } })
    expect(notice).toHaveTextContent(
      'Holiday messages can only use {firstName}, {patientName} and {clinicName}; patients would see {date} typed out as it is. Remove it to send.'
    )
    expect(notice).not.toHaveTextContent(/brace/i)
    expect(sendButton()).toBeDisabled()
    expect(sendButton()).toHaveAttribute('aria-describedby', notice.id)

    fireEvent.change(messageBox(), { target: { value: 'We are closed tomorrow, {firstName}.' } })
    expect(notice).toHaveTextContent('')
    expect(sendButton()).toBeEnabled()
  })

  it("shows a template a holiday message can't fill, but does not offer it", async () => {
    renderWithRouter(<HolidaysPage />)
    await screen.findByRole('combobox', { name: 'Template' })
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/reminder-templates'))
    fireEvent.click(screen.getByRole('combobox', { name: 'Template' }))

    const reminder = await screen.findByRole('option', { name: /Appointment — Reminder/ })
    expect(reminder).toHaveAttribute('aria-disabled', 'true')
    expect(reminder).toHaveTextContent("needs details a bulk message can't fill")
  })
})

describe('CRM → Holidays — the question before sending (UX-7)', () => {
  const typeAndSend = async (text = 'We are closed on Monday, {firstName}.') => {
    renderWithRouter(<HolidaysPage />)
    fireEvent.change(messageBox(), { target: { value: text } })
    fireEvent.click(sendButton())
  }

  it('asks how many patients, what sending does, and sends once it is confirmed', async () => {
    await typeAndSend()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(confirmSpy).toHaveBeenCalledWith({
      title: 'Send this text to 2 patients?',
      description:
        'Each patient gets it once and it uses SMS credit. A sent text cannot be recalled.',
      confirmLabel: 'Send to 2 patients',
      tone: 'default',
    })
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Holiday text queued for 2 patients.')
    )
  })

  it('sends nothing when the question is declined', async () => {
    confirmSpy.mockResolvedValue(false)
    await typeAndSend()

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
    expect(api.post).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('speaks of one patient in the singular — never "to 1 patients"', async () => {
    patients = [AMA]
    await typeAndSend()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Send this text to 1 patient?',
        confirmLabel: 'Send to 1 patient',
        description:
          'The patient gets it once and it uses SMS credit. A sent text cannot be recalled.',
      })
    )
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Holiday text queued for 1 patient.')
    )
  })

  it('leaves out patients who asked not to be contacted, and says how many', async () => {
    patients = [
      AMA,
      { ...KOFI, doNotContact: true },
      { id: 'p3', name: 'Esi Owusu', phone: '0240000003', doNotContact: true },
    ]
    await typeAndSend()

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const body = vi.mocked(api.post).mock.calls[0][1] as {
      recipients: Array<{ patientId: string }>
    }
    expect(body.recipients.map((r) => r.patientId)).toEqual(['p1'])
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Send this text to 1 patient?',
        description:
          'The patient gets it once and it uses SMS credit. A sent text cannot be recalled. 2 patients who have asked not to be contacted are left out.',
      })
    )
  })

  it('says so for a single patient who asked not to be contacted', async () => {
    patients = [AMA, { ...KOFI, doNotContact: true }]
    await typeAndSend()

    await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
    const asked = confirmSpy.mock.calls[0][0] as { description: string }
    expect(asked.description).toMatch(/1 patient who has asked not to be contacted is left out\.$/)
  })
})

// Final review R3a-03: a child is texted at the guardian's number when there is one, as the server
// does everywhere else; the page took the child's own number first.
describe('CRM → Holidays — which number a patient is texted at (R3a-03)', () => {
  const sendAndRead = async () => {
    renderWithRouter(<HolidaysPage />)
    fireEvent.change(messageBox(), { target: { value: 'We are closed on Monday.' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const body = vi.mocked(api.post).mock.calls[0][1] as {
      recipients: Array<{ patientId: string; phone: string }>
    }
    return body.recipients.map((r) => [r.patientId, r.phone])
  }

  it('a child who has both numbers is texted at the guardian’s; an adult on their own', async () => {
    patients = [
      AMA,
      {
        id: 'p-kid',
        name: 'Kojo (child)',
        phone: '0240000009',
        isChild: true,
        guardianPhone: '0200000002',
      },
    ]

    expect(await sendAndRead()).toEqual([
      ['p1', '0240000001'],
      ['p-kid', '0200000002'],
    ])
  })

  it('a child with no guardian number is texted at their own; one with only the guardian’s at that', async () => {
    patients = [
      { id: 'a', name: 'Child A', phone: '0240000011', isChild: true, guardianPhone: '  ' },
      { id: 'b', name: 'Child B', isChild: true, guardianPhone: '0200000012' },
    ]

    expect(await sendAndRead()).toEqual([
      ['a', '0240000011'],
      ['b', '0200000012'],
    ])
  })

  it('an adult with a stray guardian number is still texted at their own', async () => {
    patients = [{ ...AMA, isChild: false, guardianPhone: '0200000099' }]

    expect(await sendAndRead()).toEqual([['p1', '0240000001']])
  })
})

// Final review R2-1 / R3a-05: what the server did with the batch is what the page says.
describe('CRM → Holidays — what the server did with the batch (R2-1)', () => {
  const typeAndSend = async () => {
    renderWithRouter(<HolidaysPage />)
    fireEvent.change(messageBox(), { target: { value: 'We are closed on Monday, {firstName}.' } })
    fireEvent.click(sendButton())
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  }

  it('patients the server left out are named and counted', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      accepted: 1,
      skippedDoNotContact: 1,
    } as never)

    await typeAndSend()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Queued for 1 patient; 1 left out because they asked not to be contacted or are archived.'
      )
    )
  })

  it('a batch with nobody left: "Nothing was sent", not "queued"', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      status: 'skipped',
      accepted: 0,
      skippedDoNotContact: 2,
      message: 'Nothing was sent: every patient in this batch has opted out of messages',
    } as never)

    await typeAndSend()

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Nothing was sent: every patient in this batch has opted out of messages'
      )
    )
    expect(toast.success).not.toHaveBeenCalled()
  })
})

describe('CRM → Holidays — the compose card (UX-31, UX-5)', () => {
  it('the counter says about how many texts the message uses, like Bulk SMS', async () => {
    renderWithRouter(<HolidaysPage />)
    expect(screen.getByText('0 / 918 characters · about 1 SMS')).toBeInTheDocument()

    fireEvent.change(messageBox(), { target: { value: 'a'.repeat(200) } })
    expect(screen.getByText('200 / 918 characters · about 2 SMS')).toBeInTheDocument()

    // One special character makes every text hold 70, and the counter says so.
    fireEvent.change(messageBox(), { target: { value: `${'a'.repeat(199)}—` } })
    expect(
      screen.getByText(
        '200 / 918 characters · about 3 SMS · a special character makes each SMS shorter (70 characters)'
      )
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('/ 160')
  })

  it('the history refresh button has a name', async () => {
    renderWithRouter(<HolidaysPage />)
    expect(await screen.findByRole('button', { name: 'Refresh history' })).toBeInTheDocument()
  })

  it('the template name goes once the text is edited, as in Bulk SMS', async () => {
    renderWithRouter(<HolidaysPage />)
    await pick(/Holiday greeting/)
    const picker = screen.getByRole('combobox', { name: 'Template' })
    expect(picker).toHaveTextContent('Holiday greeting')

    fireEvent.change(messageBox(), {
      target: { value: `${GREETING.messageTemplate} Please book early.` },
    })

    expect(picker).not.toHaveTextContent('Holiday greeting')
    expect(picker).toHaveTextContent('Start from a saved template (optional)')
  })

  it('names under the picker the templates a holiday message cannot use', async () => {
    renderWithRouter(<HolidaysPage />)

    const note = await screen.findByText(/Not offered:/)
    expect(note).toHaveTextContent(
      "Not offered: “Appointment — Reminder” — it needs details this message can't fill."
    )
    expect(screen.getByRole('combobox', { name: 'Template' })).toHaveAttribute(
      'aria-describedby',
      note.id
    )
  })
})

describe('CRM → Holidays — when the templates do not load (UX-6)', () => {
  it('says so under the picker and offers to try again', async () => {
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url.startsWith('/api/reminder-templates')
        ? { success: false, error: 'boom' }
        : { success: true, data: [] }) as never)
    renderWithRouter(<HolidaysPage />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load the templates.')
    vi.mocked(api.get).mockImplementation((async (url: string) =>
      url.startsWith('/api/reminder-templates')
        ? { success: true, data: [GREETING] }
        : { success: true, data: [] }) as never)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('combobox', { name: 'Template' }))
    expect(await screen.findByRole('option', { name: /Holiday greeting/ })).toBeInTheDocument()
  })
})

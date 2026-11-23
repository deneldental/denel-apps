/**
 * Messaging → Bulk SMS: the "From" box is an optional override (walk problem P1-06).
 *
 * It used to be pre-filled with the sender name saved in Clinic Info, so every bulk text went out
 * under THAT value instead of the Hubtel page's — the one place the sender name now lives. The box
 * starts blank, blank means "use the clinic's sender name" (the server picks it), and so a blank
 * box must send NO sender at all.
 *
 * Fix batch F1: Bulk SMS asks before it sends (UX-7), the "From" box holds at most 11 characters
 * and says so (3-15), the counter says about how many texts, counting the 70-character kind when
 * the message holds a special character (3-22), and the templates it cannot use are named under the
 * picker (UX-5).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/actions/sms', () => ({ sendSMS: vi.fn() }))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))
// The audience builder is a form of its own; here it just hands over the resolved patients.
const audience = vi.hoisted(() => ({
  list: [{ patientId: 'p1', patientName: 'Ama Mensah', phone: '0240000001' }],
}))
vi.mock('@/features/crm/components/audience-builder-panel', async () => {
  const { useEffect } = await import('react')
  return {
    AudienceBuilderPanel: ({
      onResolved,
    }: {
      onResolved: (r: Array<{ patientId: string; patientName: string; phone: string }>) => void
    }) => {
      useEffect(() => {
        onResolved(audience.list)
      }, [onResolved])
      return null
    },
  }
})

import { toast } from 'sonner'
import { BulkSMSTab } from '@/features/messaging/components/bulk-sms-tab'
import { sendSMS } from '@/lib/actions/sms'
import { api } from '@/lib/api-client'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

const AMA = { patientId: 'p1', patientName: 'Ama Mensah', phone: '0240000001' }

beforeAll(installRadixPolyfills)
beforeEach(() => {
  audience.list = [AMA]
  vi.mocked(api.get).mockResolvedValue({ success: true, data: [] })
  vi.mocked(sendSMS).mockResolvedValue({ success: true })
})
afterEach(() => vi.clearAllMocks())

/** Press the send button and answer the question it asks. */
async function sendAndConfirm(label: string) {
  const send = await screen.findByRole('button', { name: label })
  await waitFor(() => expect(send).toBeEnabled())
  fireEvent.click(send)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: label }))
}

async function writeMessageAndSend(from?: string) {
  renderWithRouter(<BulkSMSTab />)
  if (from !== undefined) {
    fireEvent.change(screen.getByLabelText('From (Sender Name)'), { target: { value: from } })
  }
  fireEvent.change(screen.getByLabelText('Message Content'), { target: { value: 'See you soon' } })
  await sendAndConfirm('Send to 1 patient')
  await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
  return vi.mocked(sendSMS).mock.calls[0]
}

describe('Bulk SMS — the From box', () => {
  it('starts blank and says what blank means', () => {
    renderWithRouter(<BulkSMSTab />)

    const from = screen.getByLabelText('From (Sender Name)')
    expect(from).toHaveValue('')
    expect(from).toHaveAttribute('placeholder', "Leave blank to use the clinic's sender name")
  })

  it('sends with no sender when the box is blank', async () => {
    const [recipients, sender, type] = await writeMessageAndSend()

    expect(sender).toBeUndefined()
    expect(type).toBe('bulk')
    expect(recipients).toEqual([
      expect.objectContaining({ phone: '0240000001', message: 'See you soon', patientId: 'p1' }),
    ])
  })

  it('sends with no sender when the box holds only spaces', async () => {
    const [, sender] = await writeMessageAndSend('   ')

    expect(sender).toBeUndefined()
  })

  it('sends the name an admin typed, without the spaces around it', async () => {
    const [, sender] = await writeMessageAndSend(' DenelCare ')

    expect(sender).toBe('DenelCare')
  })

  it('holds at most 11 characters, and says so (a longer name is rejected by Hubtel)', () => {
    renderWithRouter(<BulkSMSTab />)

    const from = screen.getByLabelText('From (Sender Name)')
    expect(from).toHaveAttribute('maxLength', '11')
    const hint = document.getElementById(from.getAttribute('aria-describedby') as string)
    expect(hint).toHaveTextContent('At most 11 characters. Patients see it as the sender.')
  })
})

// The server fills {{clinicName}} with the clinic's name as patient texts say it (Clinic Info's
// Short name), not with the sender name; the preview says the same (Task 4.4).
describe('Bulk SMS — the preview', () => {
  it("fills {{clinicName}} with the clinic's Short name, not the From box", async () => {
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('From (Sender Name)'), {
      target: { value: 'DenelCare' },
    })
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'Hi {{firstName}}, warm wishes from {{clinicName}}' },
    })

    fireEvent.click(screen.getByRole('button', { name: /preview/i }))

    expect(await screen.findByText('Hi John, warm wishes from Smile Dental')).toBeInTheDocument()
  })
})

// Fix round 2, part B (review I5): Bulk fills only the first name, the patient's name and the
// clinic's name. A message with anything else — {date}, {time}, a link — would reach every
// recipient as typed, so the screen says so and will not send it; the template picker shows
// such a template but does not offer it; the preview fills exactly what the server fills.
describe('Bulk SMS — details a bulk message can fill', () => {
  const REMINDER = {
    id: 't-reminder',
    name: 'Appointment — Reminder',
    messageTemplate:
      'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}.',
    isActive: true,
  }
  const GREETING = {
    id: 't-greeting',
    name: 'Holiday greeting',
    messageTemplate: 'Happy holidays {firstName}, from all of us at {clinicName}!',
    isActive: true,
  }

  it("names what it can't fill and will not send until it is removed", async () => {
    renderWithRouter(<BulkSMSTab />)
    const send = await screen.findByRole('button', { name: 'Send to 1 patient' })
    const notice = screen.getByRole('status')
    expect(notice).toHaveTextContent('')

    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'Hi {firstName}, see you {date} at {{time}}' },
    })
    expect(notice).toHaveTextContent(
      'Bulk messages can only use {firstName}, {patientName} and {clinicName}; the patient would see {date} and {time} typed out as they are. Remove them to send.'
    )
    expect(notice).not.toHaveTextContent(/brace/i)
    expect(send).toBeDisabled()
    expect(send).toHaveAttribute('aria-describedby', notice.id)

    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'Hi {firstName}, see you soon at {clinicName}' },
    })
    expect(notice).toHaveTextContent('')
    await waitFor(() => expect(send).toBeEnabled())
  })

  it("shows a template a bulk message can't fill, but does not offer it", async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [REMINDER, GREETING] })
    renderWithRouter(<BulkSMSTab />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Message Template' }))

    const reminder = await screen.findByRole('option', { name: /Appointment — Reminder/ })
    expect(reminder).toHaveAttribute('aria-disabled', 'true')
    expect(reminder).toHaveTextContent("needs details a bulk message can't fill")
    const greeting = screen.getByRole('option', { name: /Holiday greeting/ })
    expect(greeting).not.toHaveAttribute('aria-disabled', 'true')

    fireEvent.click(greeting)
    expect(screen.getByLabelText('Message Content')).toHaveValue(
      'Happy holidays {{firstName}}, from all of us at {{clinicName}}!'
    )
  })

  it('names under the picker the templates it cannot use, and the picker points to that note', async () => {
    vi.mocked(api.get).mockResolvedValue({ success: true, data: [REMINDER, GREETING] })
    renderWithRouter(<BulkSMSTab />)

    const note = await screen.findByText(/Not offered:/)
    expect(note).toHaveTextContent(
      "Not offered: “Appointment — Reminder” — it needs details this message can't fill."
    )
    expect(screen.getByRole('combobox', { name: 'Message Template' })).toHaveAttribute(
      'aria-describedby',
      note.id
    )
  })

  it('the preview fills both spellings, whatever their capitals, as the server does', async () => {
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'Hi {FIRSTNAME} ({patientName}), from {{ClinicName}}' },
    })

    fireEvent.click(screen.getByRole('button', { name: /preview/i }))

    expect(await screen.findByText('Hi John (John Mensah), from Smile Dental')).toBeInTheDocument()
  })

  it('the insert buttons are buttons (keyboard and screen readers reach them)', async () => {
    renderWithRouter(<BulkSMSTab />)
    fireEvent.click(screen.getByRole('button', { name: 'Insert {{patientName}}' }))
    expect(screen.getByLabelText('Message Content')).toHaveValue('{{patientName}}')
  })
})

// UX-7: Bulk SMS sent to every ticked patient the moment the button was pressed, and the button
// said "1 Recipients". Real texts are on and cost credit.
describe('Bulk SMS — the question before sending (UX-7)', () => {
  const PATIENTS = [
    AMA,
    { patientId: 'p2', patientName: 'Kofi Boateng', phone: '0240000002' },
    { patientId: 'p3', patientName: 'Esi Owusu', phone: '0240000003' },
  ]

  it('labels the button with the number of patients, in the singular for one', async () => {
    renderWithRouter(<BulkSMSTab />)
    expect(await screen.findByRole('button', { name: 'Send to 1 patient' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Recipients/ })).not.toBeInTheDocument()
  })

  it('sends nothing when the button is pressed — it asks first, with the count and the consequences', async () => {
    audience.list = PATIENTS
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'See you soon' },
    })
    const send = await screen.findByRole('button', { name: 'Send to 3 patients' })
    await waitFor(() => expect(send).toBeEnabled())

    fireEvent.click(send)

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Send this text to 3 patients?')
    expect(dialog).toHaveTextContent(
      'Each patient gets it once and it uses SMS credit. A sent text cannot be recalled.'
    )
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('Cancel sends nothing and keeps the message', async () => {
    audience.list = PATIENTS
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'See you soon' },
    })
    const send = await screen.findByRole('button', { name: 'Send to 3 patients' })
    await waitFor(() => expect(send).toBeEnabled())
    fireEvent.click(send)

    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' })
    )

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(sendSMS).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Message Content')).toHaveValue('See you soon')
  })

  it('sends to every ticked patient once the question is answered, and says it is queued', async () => {
    audience.list = PATIENTS
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'See you soon' },
    })

    await sendAndConfirm('Send to 3 patients')

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    expect(vi.mocked(sendSMS).mock.calls[0][0]).toHaveLength(3)
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Text queued for 3 patients.'))
  })

  it('the count follows the ticks', async () => {
    audience.list = PATIENTS
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'See you soon' },
    })
    expect(await screen.findByRole('button', { name: 'Send to 3 patients' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('checkbox', { name: /Esi Owusu/ }))

    expect(await screen.findByRole('button', { name: 'Send to 2 patients' })).toBeInTheDocument()
  })
})

// Final review R2-1 / R3a-05: the server leaves out patients who asked not to be contacted and says
// how many it queued; the tab said "queued for N" from the number it had sent, and when everyone was
// left out it still said so.
describe('Bulk SMS — what the server did with the batch (R2-1)', () => {
  const PATIENTS = [
    AMA,
    { patientId: 'p2', patientName: 'Kofi Boateng', phone: '0240000002' },
    { patientId: 'p3', patientName: 'Esi Owusu', phone: '0240000003' },
  ]

  async function sendThree() {
    audience.list = PATIENTS
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'See you soon' },
    })
    await sendAndConfirm('Send to 3 patients')
    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
  }

  it('patients left out are named and counted: "Queued for 2 patients; 1 left out…"', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      accepted: 2,
      skippedDoNotContact: 1,
    } as never)

    await sendThree()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Queued for 2 patients; 1 left out because they asked not to be contacted or are archived.'
      )
    )
    expect(toast.success).not.toHaveBeenCalledWith('Text queued for 3 patients.')
  })

  it('everyone left out: "Nothing was sent", and the message is kept', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      status: 'skipped',
      accepted: 0,
      skippedDoNotContact: 3,
      message: 'Nothing was sent: every patient in this batch has opted out of messages',
    } as never)

    await sendThree()

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Nothing was sent: every patient in this batch has opted out of messages'
      )
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Message Content')).toHaveValue('See you soon')
  })

  it('a refusal shows the server’s sentence and keeps the message', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: false,
      error: 'The sender name is not valid.',
    } as never)

    await sendThree()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The sender name is not valid.'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Message Content')).toHaveValue('See you soon')
  })

  it('a refusal with no sentence still says it failed', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: false } as never)

    await sendThree()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to send SMS'))
  })

  it('a send that went through clears the message, as before', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: true,
      accepted: 3,
      skippedDoNotContact: 0,
    } as never)

    await sendThree()

    await waitFor(() => expect(screen.getByLabelText('Message Content')).toHaveValue(''))
  })
})

// 3-22: the counter divided by 160 whatever the characters.
describe('Bulk SMS — the counter (3-22)', () => {
  it('says about how many texts', async () => {
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: 'a'.repeat(200) },
    })
    expect(screen.getByText('200 / 765 characters · about 2 SMS')).toBeInTheDocument()
  })

  it('counts the 70-character kind when the message holds a special character, and says so', async () => {
    renderWithRouter(<BulkSMSTab />)
    fireEvent.change(screen.getByLabelText('Message Content'), {
      target: { value: `${'a'.repeat(99)}—` },
    })
    expect(
      screen.getByText(
        '100 / 765 characters · about 2 SMS · a special character makes each SMS shorter (70 characters)'
      )
    ).toBeInTheDocument()
  })
})

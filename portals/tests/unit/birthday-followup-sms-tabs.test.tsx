/**
 * Messaging → Birthday SMS and Follow-up SMS (Fix batch F1: UX-7, UX-31, 3-9, 3-15).
 *
 * Both tabs send a text to every patient in their list with one "Send All" button, with no question;
 * each filled its own `{{name}}` / `{{age}}` / `{{type}}` / `{{date}}` and let anything else through
 * to the patient as typed (Bulk SMS warned and refused); both signed the default text with the
 * clinic's long name where every other patient text says the Short name; and their "From" box took
 * any length although Hubtel refuses a sender name longer than 11 characters.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/actions/sms', () => ({
  getUpcomingBirthdays: vi.fn(),
  getFollowupAppointments: vi.fn(),
  sendSMS: vi.fn(),
}))
vi.mock('@/lib/branding-context', () => ({
  useBranding: () => ({ name: 'Smile Dental Clinic', shortName: 'Smile Dental' }),
}))

import { BirthdaySMSTab } from '@/features/messaging/components/birthday-sms-tab'
import { FollowupSMSTab } from '@/features/messaging/components/followup-sms-tab'
import { getFollowupAppointments, getUpcomingBirthdays, sendSMS } from '@/lib/actions/sms'
import { renderWithRouter } from './_test-utils'

const BIRTHDAYS = [
  {
    patientId: 'p1',
    patientName: 'Ama Mensah',
    phone: '0240000001',
    dateOfBirth: '1990-11-03',
    birthdayDate: '2026-11-03',
    daysUntil: 5,
    age: 36,
  },
  {
    patientId: 'p2',
    patientName: 'Kofi Boateng',
    phone: '0240000002',
    dateOfBirth: '1985-11-04',
    birthdayDate: '2026-11-04',
    daysUntil: 6,
    age: 41,
  },
  {
    patientId: 'p3',
    patientName: 'No Phone',
    phone: null,
    dateOfBirth: '1980-11-05',
    birthdayDate: '2026-11-05',
    daysUntil: 7,
    age: 46,
  },
]
const FOLLOWUPS = [
  {
    appointmentId: 'a1',
    patientId: 'p1',
    patientName: 'Ama Mensah',
    phone: '0240000001',
    appointmentDate: '2026-10-27T09:00:00.000Z',
    // The stored value is the type's slug; the server also sends its display name (batch B2, 3-7).
    appointmentType: 'check_up',
    typeLabel: 'Check-up',
  },
  {
    appointmentId: 'a2',
    patientId: 'p2',
    patientName: 'Kofi Boateng',
    phone: '0240000002',
    appointmentDate: '2026-10-28T10:00:00.000Z',
    appointmentType: 'scaling',
    typeLabel: 'Scaling',
  },
]

beforeEach(() => {
  vi.mocked(getUpcomingBirthdays).mockResolvedValue({ success: true, data: BIRTHDAYS } as never)
  vi.mocked(getFollowupAppointments).mockResolvedValue({ success: true, data: FOLLOWUPS } as never)
  vi.mocked(sendSMS).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

const messageBox = (label: string) => screen.getByLabelText(label)

describe('Birthday SMS', () => {
  async function renderLoaded() {
    renderWithRouter(<BirthdaySMSTab />)
    await screen.findByText('Ama Mensah')
  }

  it('signs the default text with the clinic’s Short name, like every other patient text (3-9)', async () => {
    renderWithRouter(<BirthdaySMSTab />)

    const box = messageBox('Message Template') as HTMLTextAreaElement
    expect(box.value).toContain('- Smile Dental')
    expect(box.value).not.toContain('Smile Dental Clinic')
  })

  it('lists the details it can fill as chips', async () => {
    await renderLoaded()

    const chips = screen.getByText('You can use:').parentElement as HTMLElement
    for (const token of [
      '{{name}}',
      '{{age}}',
      '{{firstName}}',
      '{{patientName}}',
      '{{clinicName}}',
    ])
      expect(within(chips).getByText(token)).toBeInTheDocument()
    expect(within(chips).queryByText('{{date}}')).not.toBeInTheDocument()
  })

  it('names a detail it cannot fill and will not send until it is removed', async () => {
    await renderLoaded()
    const notice = screen.getByRole('status')
    expect(notice).toHaveTextContent('')
    const sendAll = screen.getByRole('button', { name: 'Send All' })
    expect(sendAll).toBeEnabled()

    fireEvent.change(messageBox('Message Template'), {
      target: { value: 'Happy birthday {{name}}, see you {{date}}!' },
    })

    expect(notice).toHaveTextContent(
      'Birthday messages can only use {name}, {age}, {firstName}, {patientName} and {clinicName}; the patient would see {date} typed out as it is. Remove it to send.'
    )
    expect(sendAll).toBeDisabled()
    expect(sendAll).toHaveAttribute('aria-describedby', notice.id)
    // Nor does any single "Send" in the list.
    for (const send of screen.getAllByRole('button', { name: 'Send' })) expect(send).toBeDisabled()

    fireEvent.change(messageBox('Message Template'), {
      target: { value: 'Happy birthday {{name}}!' },
    })
    expect(notice).toHaveTextContent('')
    expect(sendAll).toBeEnabled()
  })

  it('asks before "Send All" sends, with the number of patients it will reach', async () => {
    await renderLoaded()

    fireEvent.click(screen.getByRole('button', { name: 'Send All' }))

    const dialog = await screen.findByRole('dialog')
    // Two of the three have a phone number.
    expect(dialog).toHaveTextContent('Send this text to 2 patients?')
    expect(dialog).toHaveTextContent(
      'Each patient gets it once and it uses SMS credit. A sent text cannot be recalled.'
    )
    expect(sendSMS).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(sendSMS).not.toHaveBeenCalled()
  })

  it('sends once the question is answered — each text with the patient’s own details and name', async () => {
    await renderLoaded()
    fireEvent.change(messageBox('Message Template'), {
      target: { value: 'Happy birthday {{name}}, {{age}} today! Hello {{firstName}}.' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Send All' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send to 2 patients' })
    )

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    const [recipients, sender, type] = vi.mocked(sendSMS).mock.calls[0]
    expect(sender).toBeUndefined()
    expect(type).toBe('birthday')
    // The tab fills its own details; the server fills {{firstName}} from the patient's name, so the
    // name goes along.
    expect(recipients).toEqual([
      {
        phone: '0240000001',
        message: 'Happy birthday Ama Mensah, 36 today! Hello {{firstName}}.',
        patientId: 'p1',
        patientName: 'Ama Mensah',
      },
      {
        phone: '0240000002',
        message: 'Happy birthday Kofi Boateng, 41 today! Hello {{firstName}}.',
        patientId: 'p2',
        patientName: 'Kofi Boateng',
      },
    ])
  })

  it('the "From" box holds at most 11 characters and says so (3-15)', async () => {
    await renderLoaded()

    const from = screen.getByLabelText('From (Sender Name)')
    expect(from).toHaveAttribute('maxLength', '11')
    expect(
      document.getElementById(from.getAttribute('aria-describedby') as string)
    ).toHaveTextContent('At most 11 characters. Patients see it as the sender.')
  })
})

describe('Follow-up SMS', () => {
  async function renderLoaded() {
    renderWithRouter(<FollowupSMSTab />)
    await screen.findByText('Ama Mensah')
  }

  it('signs the default text with the clinic’s Short name (3-9)', async () => {
    renderWithRouter(<FollowupSMSTab />)

    const box = messageBox('Message Template') as HTMLTextAreaElement
    expect(box.value).toContain('- Smile Dental')
    expect(box.value).not.toContain('Smile Dental Clinic')
  })

  it('lists the details it can fill as chips, and refuses one it cannot', async () => {
    await renderLoaded()
    const chips = screen.getByText('You can use:').parentElement as HTMLElement
    for (const token of [
      '{{name}}',
      '{{type}}',
      '{{date}}',
      '{{firstName}}',
      '{{patientName}}',
      '{{clinicName}}',
    ])
      expect(within(chips).getByText(token)).toBeInTheDocument()
    expect(within(chips).queryByText('{{age}}')).not.toBeInTheDocument()

    fireEvent.change(messageBox('Message Template'), {
      target: { value: 'Hello {{name}}, you are {{age}}' },
    })
    expect(screen.getByRole('status')).toHaveTextContent(
      'Follow-up messages can only use {name}, {type}, {date}, {firstName}, {patientName} and {clinicName}; the patient would see {age} typed out as it is. Remove it to send.'
    )
    expect(screen.getByRole('button', { name: 'Send All' })).toBeDisabled()
  })

  it('asks before "Send All" sends, and sends the patient’s name along', async () => {
    await renderLoaded()
    fireEvent.change(messageBox('Message Template'), {
      target: { value: 'Hello {{name}}, how was your {{type}} on {{date}}?' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Send All' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Send this text to 2 patients?')
    expect(sendSMS).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to 2 patients' }))

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    const [recipients, sender, type] = vi.mocked(sendSMS).mock.calls[0]
    expect(sender).toBeUndefined()
    expect(type).toBe('followup')
    expect(recipients).toEqual([
      expect.objectContaining({
        message: expect.stringMatching(
          /^Hello Ama Mensah, how was your Check-up on Oct 27, 2026\?$/
        ),
        patientName: 'Ama Mensah',
      }),
      expect.objectContaining({
        message: expect.stringMatching(
          /^Hello Kofi Boateng, how was your Scaling on Oct 28, 2026\?$/
        ),
        patientName: 'Kofi Boateng',
      }),
    ])
  })

  // 3-7: "your recent check_up appointment" — the text and the table said the stored slug.
  it('says the type by its name, never its slug, in the text and in the table', async () => {
    await renderLoaded()

    expect(screen.getByText('Check-up')).toBeInTheDocument()
    expect(screen.getByText('Scaling')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('check_up')

    fireEvent.click(screen.getByRole('button', { name: 'Send All' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to 2 patients' }))

    await waitFor(() => expect(sendSMS).toHaveBeenCalledTimes(1))
    const [recipients] = vi.mocked(sendSMS).mock.calls[0]
    expect(recipients[0].message).toContain('your recent Check-up appointment')
    for (const recipient of recipients) expect(recipient.message).not.toContain('_')
  })

  it('the "From" box holds at most 11 characters (3-15)', async () => {
    await renderLoaded()
    expect(screen.getByLabelText('From (Sender Name)')).toHaveAttribute('maxLength', '11')
  })
})

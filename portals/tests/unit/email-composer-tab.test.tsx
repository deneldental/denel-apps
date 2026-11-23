/**
 * CRM → Email composer: what it says after a send (Task 8.12, fix round 1).
 *
 * `POST /api/email/send` now leaves out a patient who asked not to be contacted or is archived, and
 * answers how many (`skippedDoNotContact`, on the answer itself, beside the gateway's `sent` and
 * `failed`). The composer said "Email sent to N recipients" from the number IT sent (the mistake the
 * text screens made, final review R2-1), so a patient the server dropped was reported as e-mailed.
 * Now it says what the server did, in the same words the text screens use for the same reason; and
 * when nobody was left to e-mail the server's sentence is shown and the message is kept.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/actions/email', () => ({
  sendEmail: vi.fn(),
  getEmailConfigStatus: vi.fn(async () => ({ configured: true })),
}))
vi.mock('@/lib/actions/patients', () => ({ getPatients: vi.fn() }))
// The picker is a control of its own: here it is one button per patient it is offered.
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({
    patients,
    onChange,
  }: {
    patients: Array<{ id: string; name: string }>
    onChange: (id: string) => void
  }) => (
    <div>
      {patients.map((p) => (
        <button key={p.id} type="button" onClick={() => onChange(p.id)}>
          {`Pick ${p.name}`}
        </button>
      ))}
    </div>
  ),
}))

import { toast } from 'sonner'
import { EmailComposerTab } from '@/features/crm/components/email-composer-tab'
import { sendEmail } from '@/lib/actions/email'
import { getPatients } from '@/lib/actions/patients'
import { renderWithRouter } from './_test-utils'

const AMA = { id: 'p-1', name: 'Ama Mensah', email: 'ama@example.test' }
const ESI = { id: 'p-2', name: 'Esi Owusu', email: 'esi@example.test' }
const LEFT_OUT_SENTENCE = '1 left out because they asked not to be contacted or are archived.'
const EVERYONE_LEFT_OUT =
  'Nothing was sent: every patient in this batch has asked not to be contacted or is archived.'

beforeEach(() => {
  vi.mocked(getPatients).mockResolvedValue({ success: true, data: [AMA, ESI] } as never)
})
afterEach(() => vi.clearAllMocks())

/** Add both patients, write a message and press send. */
async function composeAndSend() {
  renderWithRouter(<EmailComposerTab />)
  for (const p of [AMA, ESI]) {
    fireEvent.click(await screen.findByRole('button', { name: `Pick ${p.name}` }))
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  }
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Holiday hours' } })
  fireEvent.change(screen.getByLabelText('Message Body'), {
    target: { value: 'Dear {PatientName}' },
  })
  const send = await screen.findByRole('button', { name: 'Send Email to 2 Recipients' })
  await waitFor(() => expect(send).toBeEnabled())
  fireEvent.click(send)
  await waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(1))
}

describe('the e-mail composer says what the server did', () => {
  it('a recipient the server left out is counted as left out, and not as e-mailed', async () => {
    vi.mocked(sendEmail).mockResolvedValue({
      success: true,
      sent: 1,
      failed: 0,
      skippedDoNotContact: 1,
    } as never)

    await composeAndSend()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`Email sent to 1 recipient; ${LEFT_OUT_SENTENCE}`)
    )
    expect(toast.success).not.toHaveBeenCalledWith('Email sent to 2 recipients')
    // What was sent was sent: the form is cleared, as after any send.
    expect(screen.getByLabelText('Subject')).toHaveValue('')
  })

  it('an answer that carries no `sent` still says how many were left out', async () => {
    vi.mocked(sendEmail).mockResolvedValue({ success: true, skippedDoNotContact: 1 } as never)

    await composeAndSend()

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(`Email sent to 1 recipient; ${LEFT_OUT_SENTENCE}`)
    )
  })

  it('nobody left out: the sentence is the one it always was', async () => {
    vi.mocked(sendEmail).mockResolvedValue({
      success: true,
      sent: 2,
      failed: 0,
      skippedDoNotContact: 0,
    } as never)

    await composeAndSend()

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Email sent to 2 recipients'))
  })

  it('an answer that says nothing about who was left out keeps the old sentence', async () => {
    vi.mocked(sendEmail).mockResolvedValue({ success: true } as never)

    await composeAndSend()

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Email sent to 2 recipients'))
  })

  it('everyone left out: the server’s sentence is shown, nothing is called sent, and the message is kept', async () => {
    vi.mocked(sendEmail).mockResolvedValue({
      success: false,
      error: EVERYONE_LEFT_OUT,
      skippedDoNotContact: 2,
    } as never)

    await composeAndSend()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(EVERYONE_LEFT_OUT))
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Subject')).toHaveValue('Holiday hours')
    expect(screen.getByText('Recipients (2)')).toBeInTheDocument()
  })
})

// Fix round 2: a send where SOME e-mails failed is a 207 whose answer says `success: false`, and it is not a
// refusal: the others went out. The composer read the counts from `res.data`, which this route never sends
// (the answer is flat), so the "Sent N, M failed" sentence could never be reached and a send that had partly
// gone came out as the generic "Failed to send email".
describe('a send where some e-mails failed (HTTP 207, success: false)', () => {
  it('a partial send says how many went and how many failed', async () => {
    vi.mocked(sendEmail).mockResolvedValue({
      success: false,
      sent: 1,
      failed: 1,
      skippedDoNotContact: 0,
      results: [
        { success: true, to: AMA.email },
        { success: false, to: ESI.email, error: 'Resend API error' },
      ],
    } as never)

    await composeAndSend()

    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('Sent 1, 1 failed'))
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    // Some went, so the message is done with, as after any send.
    expect(screen.getByLabelText('Subject')).toHaveValue('')
  })

  it('a partial send that also left patients out says so', async () => {
    vi.mocked(sendEmail).mockResolvedValue({
      success: false,
      sent: 1,
      failed: 1,
      skippedDoNotContact: 1,
    } as never)

    await composeAndSend()

    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(`Sent 1, 1 failed; ${LEFT_OUT_SENTENCE}`)
    )
  })

  it('when every e-mail failed nothing is called sent, and the message is kept to try again', async () => {
    vi.mocked(sendEmail).mockResolvedValue({
      success: false,
      sent: 0,
      failed: 2,
      skippedDoNotContact: 0,
    } as never)

    await composeAndSend()

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to send email'))
    expect(toast.warning).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Subject')).toHaveValue('Holiday hours')
  })
})

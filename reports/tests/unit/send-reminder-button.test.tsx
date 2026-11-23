/**
 * Reports — the "Remind" button on the Overdue Payments card (batch B2, 3-10).
 *
 * `POST /api/reminders/payment` used to take the patient's name, phone and the amount from the
 * browser and state that amount as the debt. The server now reads all three itself, so the button
 * sends the patient's id and nothing else (same call as the portal's).
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../lib/actions/reminders', () => ({ sendPaymentReminder: vi.fn() }))

import { OverduePaymentsCard } from '../../components/dashboard/overdue-payments-card'
import { SendReminderButton } from '../../components/payments/send-reminder-button'
import { sendPaymentReminder } from '../../lib/actions/reminders'

const { toast } = await import('sonner')

beforeEach(() => {
  vi.mocked(sendPaymentReminder).mockResolvedValue({ success: true })
})
afterEach(() => vi.resetAllMocks())

describe('reports SendReminderButton', () => {
  it('sends the patient id and nothing else', async () => {
    render(<SendReminderButton patientId="pat-1" />)

    fireEvent.click(screen.getByRole('button', { name: /remind/i }))

    await waitFor(() => expect(sendPaymentReminder).toHaveBeenCalledTimes(1))
    expect(sendPaymentReminder).toHaveBeenCalledWith({ patientId: 'pat-1' })
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
  })

  it('shows the sentence of the server when it refuses', async () => {
    vi.mocked(sendPaymentReminder).mockResolvedValue({
      success: false,
      error: 'This patient has nothing outstanding.',
    })
    render(<SendReminderButton patientId="pat-1" />)

    fireEvent.click(screen.getByRole('button', { name: /remind/i }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This patient has nothing outstanding.')
    )
  })

  it('is what the Overdue Payments card renders for each plan', async () => {
    render(
      <MemoryRouter>
        <OverduePaymentsCard
          overduePayments={[
            {
              id: 'plan-1',
              patient: {
                id: 'pat-7',
                name: 'Ama Mensah',
                phone: '0240000001',
                guardianPhone: null,
                isChild: false,
              },
              totalAmount: 100_000,
              amountPerInstallment: 10_000,
              paymentFrequency: 'monthly',
              startDate: new Date('2026-08-01T00:00:00Z'),
              payments: [],
            },
          ]}
        />
      </MemoryRouter>
    )

    fireEvent.click(screen.getByRole('button', { name: /remind/i }))

    await waitFor(() => expect(sendPaymentReminder).toHaveBeenCalledWith({ patientId: 'pat-7' }))
  })
})

/**
 * Task 8.13 (P2-23) — Plan Payment's own guard and the Receive Payment dialog it hands over to.
 *
 * Without a preset patient the sheet asks for one; once the patient has an active plan it renders
 * Receive Payment in its place, which is where the payment is typed, posted and its receipt shown (that
 * dialog guards itself). The sheet's own guard counted the picked patient as unsaved work all the same,
 * so after a plan payment was taken, with its receipt on screen, the browser still asked "Leave site?".
 * The sheet is only what is on screen at the picker stage, and guards only that.
 *
 * The sheet is real. Receive Payment, the patient picker and the reads are stubbed.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/patients', () => ({ getPatient: vi.fn() }))
vi.mock('@/lib/actions/payment-plans', () => ({ getPaymentPlanByPatientId: vi.fn() }))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: ({ open }: { open: boolean }) =>
    open ? <div>receive payment dialog</div> : null,
}))
vi.mock('@/shared/components/patient-picker', () => ({
  PatientPicker: ({
    onChange,
  }: {
    onChange: (id: string, patient: Record<string, unknown>) => void
  }) => (
    <button
      type="button"
      onClick={() => onChange('pat-9', { id: 'pat-9', name: 'Kofi Boateng', patientId: 'P-009' })}
    >
      Pick a patient
    </button>
  ),
}))

import { PlanPaymentSheet } from '@/features/payments/components/plan-payment-sheet'
import { getPatient } from '@/lib/actions/patients'
import { getPaymentPlanByPatientId } from '@/lib/actions/payment-plans'
import { browserAsks } from './_browser-asks'
import { renderWithRouter } from './_test-utils'

beforeEach(() => {
  vi.mocked(getPatient).mockResolvedValue({
    success: true,
    data: { id: 'pat-1', name: 'Ama Mensah' },
  } as never)
  vi.mocked(getPaymentPlanByPatientId).mockResolvedValue({
    success: true,
    data: [{ id: 'plan-1' }],
  } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(props: { presetPatientId?: string } = {}) {
  const onOpenChange = vi.fn()
  renderWithRouter(<PlanPaymentSheet open onOpenChange={onOpenChange} {...props} />)
  return { onOpenChange }
}

describe('Plan Payment and the leave-page prompt', () => {
  it('asks nothing at the picker stage before a patient is chosen', async () => {
    mount()
    await screen.findByRole('button', { name: 'Pick a patient' })

    expect(browserAsks()).toBe(false)
  })

  it('a patient picked who has no active plan is work: the sheet is still on screen', async () => {
    vi.mocked(getPaymentPlanByPatientId).mockResolvedValue({ success: true, data: [] } as never)
    mount()

    fireEvent.click(await screen.findByRole('button', { name: 'Pick a patient' }))

    expect(
      await screen.findByText('This patient does not have an active payment plan.')
    ).toBeInTheDocument()
    expect(browserAsks()).toBe(true)
  })

  it('once the plan is found the Receive Payment dialog takes over, and the sheet no longer asks', async () => {
    mount()

    fireEvent.click(await screen.findByRole('button', { name: 'Pick a patient' }))

    expect(await screen.findByText('receive payment dialog')).toBeInTheDocument()
    await waitFor(() => expect(browserAsks()).toBe(false))
  })

  it('a preset patient goes straight to Receive Payment and never asks', async () => {
    mount({ presetPatientId: 'pat-1' })

    expect(await screen.findByText('receive payment dialog')).toBeInTheDocument()
    expect(browserAsks()).toBe(false)
  })
})

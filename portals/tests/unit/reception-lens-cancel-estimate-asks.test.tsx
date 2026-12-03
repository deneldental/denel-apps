/**
 * Task 8.22-C-3 (P2-209) — "Cancel Estimate" asks first.
 *
 * On reception's row the red Cancel Estimate button withdrew the doctor's estimate and sent the visit back
 * to "Needs estimate" at once, beside Confirm & pay, while Cancel Visit asked a question. A mis-click
 * cost the doctor's work. It now asks, in the same kind of dialog Cancel Visit uses; the request and the
 * toast after it are unchanged.
 *
 * The lens and its question are real. The sheets and dialogs it hands money to are probes.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getReceptionWorklist: vi.fn(),
  cancelEstimate: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))

vi.mock('@/features/payment-plans/components/payment-plan-sheet', () => ({
  PaymentPlanSheet: () => null,
}))
vi.mock('@/features/payments/components/invoice-view-sheet', () => ({
  InvoiceViewSheet: () => null,
}))
vi.mock('@/features/activity/components/confirm-estimate-sheet', () => ({
  ConfirmEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: () => null,
}))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: () => null,
}))
vi.mock('@/features/payments/components/one-time-payment-sheet', () => ({
  OneTimePaymentSheet: () => null,
}))

import { toast } from 'sonner'
import { ReceptionLens } from '@/features/activity/components/reception-lens'
import { cancelEstimate, getReceptionWorklist, type WorklistVisit } from '@/lib/actions/worklist'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const TITLE = 'Cancel this estimate?'
const BODY =
  "The doctor's estimate is withdrawn and the visit goes back to the doctor for a new one. Nothing is charged."

/** A checked-in visit whose estimate the doctor has written (a draft invoice). */
function quoted(name: string): WorklistVisit {
  return {
    appointmentId: `appt-${name}`,
    patientId: `pat-${name}`,
    patientName: name,
    patientPhone: null,
    doctorId: 'doc-1',
    doctorName: 'Mensah',
    date: '2026-12-03T09:00:00.000Z',
    status: 'checked_in',
    type: 'consultation',
    requiresEstimate: true,
    estimateStatus: 'estimate_ready',
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: false,
    treatmentBlockedReason: null,
    estimateInvoiceId: `inv-${name}`,
    estimateTotal: 15000,
    estimateInvoiceStatus: 'draft',
    treatmentPlanId: null,
    visitPaidTotal: 0,
  }
}

async function renderLens(visits: WorklistVisit[]) {
  vi.mocked(getReceptionWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-12-03', visits },
  } as never)
  renderWithRouter(<ReceptionLens date="2026-12-03" />)
  await screen.findByText(visits[0].patientName)
}

const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

/** Press the row's red Cancel Estimate and wait for the question. */
async function ask(name: string) {
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: /cancel estimate/i }))
  await screen.findByText(TITLE)
}

describe('Cancel Estimate asks first (P2-209)', () => {
  it('pressing the button sends no request and shows the question', async () => {
    await renderLens([quoted('Abena')])

    await ask('Abena')

    expect(cancelEstimate).not.toHaveBeenCalled()
    expect(screen.getByText(TITLE)).toBeInTheDocument()
    // The wording: the body says what happens to the estimate and that nothing is charged.
    expect(screen.getByText(BODY)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('offers the two answers: Cancel estimate and Keep', async () => {
    await renderLens([quoted('Abena')])
    await ask('Abena')

    expect(screen.getByRole('button', { name: 'Cancel estimate' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep' })).toBeInTheDocument()
  })

  it('Keep sends nothing and closes the question, leaving the row as it was', async () => {
    await renderLens([quoted('Abena')])
    await ask('Abena')

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))

    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
    expect(cancelEstimate).not.toHaveBeenCalled()
    expect(within(rowOf('Abena')).getByRole('button', { name: /cancel estimate/i })).toBeEnabled()
    expect(within(rowOf('Abena')).getByRole('button', { name: /confirm & pay/i })).toBeEnabled()
  })

  it('"Cancel estimate" in the question sends cancelEstimate once, with the toast and the reload it always had', async () => {
    vi.mocked(cancelEstimate).mockResolvedValue({ success: true, data: { cancelled: 1 } } as never)
    const v = quoted('Abena')
    await renderLens([v])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length
    await ask('Abena')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel estimate' }))

    await waitFor(() => expect(cancelEstimate).toHaveBeenCalledTimes(1))
    expect(cancelEstimate).toHaveBeenCalledWith(v.appointmentId)
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Estimate cancelled — back to the doctor.')
    )
    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
  })

  it('two quick clicks on the answer send one request', async () => {
    let finish: (value: unknown) => void = () => undefined
    vi.mocked(cancelEstimate).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    await renderLens([quoted('Abena')])
    await ask('Abena')
    const confirm = screen.getByRole('button', { name: 'Cancel estimate' })

    // Both clicks land before React has redrawn the buttons (inside one act): the second must not send.
    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    finish({ success: true, data: { cancelled: 1 } })

    await waitFor(() => expect(cancelEstimate).toHaveBeenCalledTimes(1))
  })

  it('a refusal is said with the server’s sentence, and the list is not reloaded', async () => {
    vi.mocked(cancelEstimate).mockResolvedValue({
      success: false,
      error: 'This visit already has an invoice.',
    } as never)
    await renderLens([quoted('Abena')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length
    await ask('Abena')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel estimate' }))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('This visit already has an invoice.')
    )
    expect(toast.success).not.toHaveBeenCalled()
    expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBe(before)
  })

  it('the question is about the visit whose button was pressed, among several estimates', async () => {
    vi.mocked(cancelEstimate).mockResolvedValue({ success: true, data: { cancelled: 1 } } as never)
    const abena = quoted('Abena')
    const yaw = quoted('Yaw')
    await renderLens([abena, yaw])

    await ask('Yaw')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel estimate' }))

    await waitFor(() => expect(cancelEstimate).toHaveBeenCalledTimes(1))
    expect(cancelEstimate).toHaveBeenCalledWith(yaw.appointmentId)
  })
})

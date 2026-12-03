/**
 * Task 8.22-C-5 (P2-211) — the buttons on reception's row have names.
 *
 * "Send to doctor for an estimate" is an icon-only stethoscope button. It carried only a `title` (a
 * tooltip), which a screen reader does not reliably read as the button's name, so it was announced as just
 * "button". It now has an `aria-label` and keeps its tooltip. The same rule holds for every button the row
 * can draw: an `aria-label`, or words of its own. A `title` alone is not a name (the rule of
 * `icon-menu-buttons-named.test.ts`, which reads the "more" menus; this reads the rows).
 *
 * The lens is real. The sheets and dialogs it hands money to are probes.
 */
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getReceptionWorklist: vi.fn(),
  cancelEstimate: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({
  updateAppointment: vi.fn(),
  completeAppointment: vi.fn(),
}))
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

import { ReceptionLens } from '@/features/activity/components/reception-lens'
import { getReceptionWorklist, type WorklistVisit } from '@/lib/actions/worklist'
import { PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

const SEND = 'Send to doctor for an estimate'

/** Today, already begun (so a visit in the chair is today's, whatever the hour the suite runs). */
const startedToday = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 1)
  return d.toISOString()
}

let n = 0
function visit(name: string, over: Partial<WorklistVisit> = {}): WorklistVisit {
  n += 1
  return {
    appointmentId: `appt-${n}`,
    patientId: `pat-${n}`,
    patientName: name,
    patientPhone: null,
    doctorId: 'doc-1',
    doctorName: 'Mensah',
    date: startedToday(),
    status: 'checked_in',
    type: 'consultation',
    requiresEstimate: false,
    estimateStatus: null,
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: false,
    treatmentBlockedReason: null,
    estimateInvoiceId: null,
    estimateTotal: null,
    estimateInvoiceStatus: null,
    treatmentPlanId: null,
    visitPaidTotal: 0,
    ...over,
  }
}

const invoiced = (name: string, status: string, over: Partial<WorklistVisit> = {}) =>
  visit(name, {
    estimateStatus: 'invoiced',
    estimateInvoiceId: `inv-of-${name}`,
    estimateTotal: 15000,
    estimateInvoiceStatus: status,
    ...over,
  })

async function renderLens(visits: WorklistVisit[]) {
  vi.mocked(getReceptionWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-12-03', visits },
  } as never)
  const view = renderWithRouter(
    <PermissionsProvider
      value={{
        isAdmin: false,
        scopes: ['portal'],
        accessibleModules: ['appointments'],
        permissions: { appointments: ['read', 'create', 'update'] },
      }}
    >
      <ReceptionLens date="2026-12-03" />
    </PermissionsProvider>
  )
  await screen.findByText(visits[0].patientName)
  return view
}

const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

describe('the stethoscope button (P2-211)', () => {
  it('is found by its accessible name, which is an aria-label and not only the tooltip', async () => {
    await renderLens([visit('Arrived Ama')])

    const send = within(rowOf('Arrived Ama')).getByRole('button', { name: SEND })
    expect(send).toHaveAttribute('aria-label', SEND)
    // The tooltip stays, for the mouse.
    expect(send).toHaveAttribute('title', SEND)
  })

  it('is named on a visit in the chair too', async () => {
    await renderLens([visit('Seated Kofi', { status: 'in_chair' })])

    expect(within(rowOf('Seated Kofi')).getByRole('button', { name: SEND })).toHaveAttribute(
      'aria-label',
      SEND
    )
  })
})

describe('every button the reception row can draw has a name of its own (a title is not one)', () => {
  it('names each button on rows in every state the lens draws', async () => {
    const { container } = await renderLens([
      // No invoice: Create invoice, the stethoscope.
      visit('Arrived Ama'),
      visit('Seated Kofi', { status: 'in_chair' }),
      // Sent to the doctor, waiting for the estimate.
      visit('Waiting Esi', { requiresEstimate: true, estimateStatus: 'awaiting_estimate' }),
      // The estimate is ready: View estimate, Confirm & pay, Cancel Estimate.
      visit('Quoted Abena', {
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-draft',
        estimateTotal: 15000,
        estimateInvoiceStatus: 'draft',
      }),
      // Owing: View invoice, Collect Payment.
      invoiced('Owing Yaw', 'issued'),
      invoiced('Partial Nana', 'partially_paid'),
      // Paid and still in the chair: View invoice, Mark completed.
      invoiced('Paid Kofi', 'paid', { status: 'in_chair' }),
      // Done.
      invoiced('Done Efua', 'paid', { status: 'completed' }),
      visit('Done Kwame', { status: 'completed' }),
    ])

    const nameless: string[] = []
    for (const el of container.querySelectorAll('button')) {
      const label = el.getAttribute('aria-label')?.trim()
      const words = el.textContent?.trim()
      if (!label && !words) nameless.push(el.outerHTML.slice(0, 160))
    }
    // The Refresh button and every row's buttons were looked at.
    expect(container.querySelectorAll('button').length).toBeGreaterThan(15)
    expect(
      nameless,
      `buttons with no accessible name (a title does not count):\n${nameless.join('\n')}`
    ).toEqual([])
  })
})

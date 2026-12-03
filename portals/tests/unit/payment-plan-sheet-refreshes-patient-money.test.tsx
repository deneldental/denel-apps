/**
 * Task 8.22-B (P2-206) — after "Payment plan created." the patient's money screens are told they are out
 * of date.
 *
 * Seen in the chapter 2 walk: the plan list refreshed, but the patient's Ledger still read Outstanding
 * GH₵0 "You're settled" and the side pin's Payment Plans card "No active plans." until the page was
 * reloaded. The sheet only called its caller's `onSuccess`, and the ledger tab's `onSuccess` refetched the
 * plan list alone; nothing told the ledger query (the Wallet and Outstanding cards, the invoice and
 * transaction tabs) or the side pin's summary. The sheet now invalidates, in the patient's own cache keys
 * (`patientMoneyKeys`), every query those cards read, so it holds for every caller: the ledger's Plans tab
 * and the Activity list's "Create a plan".
 *
 * The sheet is real; its network calls are stubbed. `patient-money-readers-refresh.test.tsx` mounts the
 * real readers and watches them change.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/payment-plans', () => ({
  createPaymentPlanWithLines: vi.fn(),
  updatePaymentPlan: vi.fn(),
}))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn(async () => ({ success: true, data: [] })),
  getServiceDoctors: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/specialists', () => ({
  listSpecialistDirectory: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

import { PaymentPlanSheet } from '@/features/payment-plans/components/payment-plan-sheet'
import { createPaymentPlanWithLines, updatePaymentPlan } from '@/lib/actions/payment-plans'
import { api } from '@/lib/api-client'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

const ESTIMATE = {
  total: 31000,
  paidAmount: 0,
  balance: 31000,
  lines: [
    {
      serviceId: null,
      description: 'Night Guard',
      quantity: 1,
      unitPrice: 22000,
      lineTotal: 22000,
    },
    { serviceId: null, description: 'Scaling', quantity: 1, unitPrice: 9000, lineTotal: 9000 },
  ],
}

/** The ledger tab's plan list: a literal key of `patient-ledger-tab.tsx`, under the plans' prefix. */
const LEDGER_PLAN_LIST = (patientId: string) =>
  ['payment-plans', 'patient', patientId, 'list'] as const

beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async () => ({ success: true, data: ESTIMATE })) as never)
  vi.mocked(createPaymentPlanWithLines).mockResolvedValue({ success: true, data: {} } as never)
  vi.mocked(updatePaymentPlan).mockResolvedValue({ success: true, data: {} } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(props: Partial<Parameters<typeof PaymentPlanSheet>[0]> = {}) {
  const onSuccess = vi.fn()
  const view = renderWithRouter(
    <PaymentPlanSheet
      patientId="pat-1"
      sourceInvoiceId="inv-1"
      open
      onOpenChange={() => {}}
      onSuccess={onSuccess}
      {...props}
    />
  )
  const invalidate = vi.spyOn(view.queryClient, 'invalidateQueries')
  return { ...view, onSuccess, invalidate }
}

async function createPlan() {
  await screen.findByText('Night Guard')
  fireEvent.change(screen.getByLabelText(/per installment/i), { target: { value: '155' } })
  fireEvent.click(screen.getByRole('button', { name: /create|save/i }))
}

describe('after a payment plan is created', () => {
  it('the ledger, the side pin’s summary and the plan lists are told they are out of date', async () => {
    const { invalidate, onSuccess } = mount()
    await createPlan()

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    // The ledger query: the Wallet and Outstanding cards, the invoice and transaction tabs.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    // The side pin's Outstanding Balance and Payment Plans cards.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('pat-1') })
    // Every plan list (the ledger's Plans tab, the Payments page's lists, the check-in card).
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })

  it('marks the entries the readers hold as stale, and only this patient’s', async () => {
    const { queryClient, onSuccess } = mount()
    // The test client drops an unobserved entry at once (`gcTime: 0`); these are held until checked.
    queryClient.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } })
    const held = [
      queryKeys.patients.balance('pat-1'),
      queryKeys.patients.summary('pat-1'),
      LEDGER_PLAN_LIST('pat-1'),
    ]
    for (const key of held) queryClient.setQueryData(key, { held: true })
    // Another patient's ledger is none of this plan's business.
    queryClient.setQueryData(queryKeys.patients.balance('pat-2'), { held: true })
    queryClient.setQueryData(queryKeys.patients.summary('pat-2'), { held: true })

    await createPlan()
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))

    for (const key of held) {
      expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true)
    }
    expect(queryClient.getQueryState(queryKeys.patients.balance('pat-2'))?.isInvalidated).toBe(
      false
    )
    expect(queryClient.getQueryState(queryKeys.patients.summary('pat-2'))?.isInvalidated).toBe(
      false
    )
  })

  it('also when the sheet is not told what to do next (no onSuccess)', async () => {
    const { invalidate } = mount({ onSuccess: undefined })
    await createPlan()

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('pat-1') })
    )
  })
})

describe('when nothing changed', () => {
  it('a plan the server refused refreshes nothing', async () => {
    vi.mocked(createPaymentPlanWithLines).mockResolvedValue({
      success: false,
      error: 'The estimate was already converted.',
    } as never)
    const { invalidate, onSuccess } = mount()
    await createPlan()

    await waitFor(() => expect(createPaymentPlanWithLines).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: /create|save/i })).toBeEnabled())
    expect(onSuccess).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
  })
})

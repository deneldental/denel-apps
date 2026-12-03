/**
 * Task 8.22-B (P2-206) — the patient page's money cards follow the money, without a reload.
 *
 * Seen in the chapter 2 walk, after "Payment plan created.": the Ledger's Outstanding card still read
 * GH₵0 "You're settled" and the side pin's Payment Plans card "No active plans." until the page was
 * reloaded (only the plan list refreshed). The side pin's two cards were also not on the query cache at
 * all: they were read once, in an effect, when the page opened, so nothing could refresh them.
 *
 * The real patient page is mounted here (the side pin and the real Ledger tab), beside the real plan
 * sheet, the way the Activity list opens it; only the network is stubbed, and it answers "after" once the
 * plan is saved. What the person sees must change by itself.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
// The page's other tabs are not under test.
vi.mock('@/features/patients/components/patient-timeline-tab', () => ({
  PatientTimelineTab: () => null,
}))
vi.mock('@/features/patient-cases/components/medical-records-sub-tabs', () => ({
  MedicalRecordsSubTabs: () => null,
}))
vi.mock('@/features/patient-media/components/documents-tab', () => ({ DocumentsTab: () => null }))
vi.mock('@/features/patients/components/statements-tab', () => ({ StatementsTab: () => null }))
vi.mock('@/features/patients/components/pwa-access-tab', () => ({ PwaAccessTab: () => null }))
vi.mock('@/features/patients/components/edit-patient-sheet', () => ({
  EditPatientSheet: () => null,
}))
vi.mock('@/features/audit-logs/components/view-audit-history-link', () => ({
  ViewAuditHistoryLink: () => null,
}))

import { PatientDetailContent } from '@/features/patients/components/patient-detail-content'
import { PaymentPlanSheet } from '@/features/payment-plans/components/payment-plan-sheet'
import { api } from '@/lib/api-client'
import { queryKeys } from '@/lib/query-keys'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

// ── What the server answers, before and after ────────────────────────────────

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

const LEDGER_SETTLED = {
  patientName: 'Ama Mensah',
  walletBalance: 0,
  walletCreditTransactions: [],
  outstandingBalance: 0,
  outstandingInvoices: [],
  completedPayments: [],
}
const LEDGER_OWING = {
  ...LEDGER_SETTLED,
  outstandingBalance: 31000,
  outstandingInvoices: [
    {
      id: 'inv-1',
      invoiceNumber: 'INV-2026-00031',
      amount: 31000,
      paidAmount: 0,
      balance: 31000,
      status: 'issued',
      dueDate: null,
      description: null,
      type: 'master',
      createdAt: '2026-12-03T09:00:00Z',
    },
  ],
}

const PLAN_SUMMARY = {
  id: 'plan-1',
  templateName: null,
  planType: 'fixed',
  totalAmount: 31000,
  amountPerInstallment: 15500,
  paymentFrequency: 'monthly',
  status: 'activated',
  installmentsPaid: 0,
  installmentsTotal: 2,
  nextDueAt: '2026-12-31',
}
const SUMMARY_NONE = { outstandingBalance: 0, paymentPlans: [] }

/** The plan as the ledger's Payment Plans tab lists it. */
const PLAN_ROW = {
  id: 'plan-1',
  planNumber: 'PLAN-0001',
  type: 'fixed',
  status: 'activated',
  totalAmount: 31000,
  amountPerInstallment: 15500,
  paymentFrequency: 'monthly',
  invoices: [],
}

/** What has happened on the "server" so far. */
const server = { planCreated: false, planStatus: 'activated' }

beforeEach(() => {
  server.planCreated = false
  server.planStatus = 'activated'
  vi.mocked(api.get).mockImplementation((async (url: string) => {
    if (url === '/api/patients/p-1/ledger') {
      return { success: true, data: server.planCreated ? LEDGER_OWING : LEDGER_SETTLED }
    }
    if (url === '/api/patients/p-1/summary') {
      return {
        success: true,
        data: server.planCreated
          ? {
              outstandingBalance: 31000,
              paymentPlans: [{ ...PLAN_SUMMARY, status: server.planStatus }],
            }
          : SUMMARY_NONE,
      }
    }
    if (url === '/api/payment-plans/patient/p-1') {
      return {
        success: true,
        data: server.planCreated ? [{ ...PLAN_ROW, status: server.planStatus }] : [],
      }
    }
    if (url.startsWith('/api/invoices/inv-1')) return { success: true, data: ESTIMATE }
    return { success: true, data: [] }
  }) as never)
  vi.mocked(api.post).mockImplementation((async (url: string) => {
    if (url === '/api/payment-plans') {
      server.planCreated = true
      return { success: true, data: { id: 'plan-1' } }
    }
    return { success: true, data: {} }
  }) as never)
  vi.mocked(api.patch).mockImplementation((async (url: string, body: { status?: string }) => {
    if (url === '/api/payment-plans/plan-1' && body.status) server.planStatus = body.status
    return { success: true, data: {} }
  }) as never)
})
afterEach(() => vi.resetAllMocks())

function patient() {
  return {
    id: 'p-1',
    name: 'Ama Mensah',
    patientId: 'FD-2609-0001',
    phone: '+233201234567',
    email: null,
    address: null,
    dob: '1990-01-01',
    gender: 'female',
    nationality: null,
    occupation: null,
    profileImage: null,
    isChild: false,
    guardianName: null,
    guardianPhone: null,
    guardianOccupation: null,
    guardianAddress: null,
    insuranceProvider: null,
    insurancePolicyNumber: null,
    emergencyContactName: null,
    emergencyContactPhone: null,
    pwaAccessEnabled: false,
    createdAt: '2026-01-01T00:00:00Z',
    tags: [],
  } as never
}

/** The patient's page on its Ledger tab, as a receptionist who opened it from the Activity list. */
function mountPage(extra: React.ReactNode = null) {
  return renderWithRouter(
    <>
      <PatientDetailContent patient={patient()} />
      {extra}
    </>,
    { initialRoute: '/patients/p-1?tab=ledger' }
  )
}

describe('after a payment plan is created from an estimate', () => {
  it('the Outstanding card and the side pin’s Payment Plans card change by themselves', async () => {
    mountPage(
      <PaymentPlanSheet patientId="p-1" sourceInvoiceId="inv-1" open onOpenChange={() => {}} />
    )
    // Before: a settled patient with no plan, on both cards.
    expect(await screen.findByText("You're settled")).toBeInTheDocument()
    expect(await screen.findByText('No active plans.')).toBeInTheDocument()

    await screen.findByText('Night Guard')
    fireEvent.change(screen.getByLabelText(/per installment/i), { target: { value: '155' } })
    fireEvent.click(screen.getByRole('button', { name: /create|save/i }))

    // After: the ledger's Outstanding card shows the amount due, and the side pin lists the plan.
    expect(await screen.findByText('Amount due', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByText("You're settled")).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('No active plans.')).not.toBeInTheDocument())
    const card = screen.getByText('fixed plan').closest('.rounded-lg') as HTMLElement
    expect(within(card).getByText('0 of 2')).toBeInTheDocument()
  })

  it('the side pin’s Outstanding Balance changes too', async () => {
    mountPage(
      <PaymentPlanSheet patientId="p-1" sourceInvoiceId="inv-1" open onOpenChange={() => {}} />
    )
    const pinBalance = async () =>
      (await screen.findByText('Outstanding Balance')).parentElement?.querySelector('span')
    await waitFor(async () => expect(await pinBalance()).toHaveTextContent('GH₵0'))

    await screen.findByText('Night Guard')
    fireEvent.change(screen.getByLabelText(/per installment/i), { target: { value: '155' } })
    fireEvent.click(screen.getByRole('button', { name: /create|save/i }))

    await waitFor(async () => expect(await pinBalance()).toHaveTextContent('GH₵310'), {
      timeout: 4000,
    })
  })
})

describe('after a plan is paused from the Payment Plans tab', () => {
  it('the side pin’s Payment Plans card follows the plan’s new status', async () => {
    server.planCreated = true
    const user = userEvent.setup()
    mountPage()
    // The side pin lists the running plan.
    expect(await screen.findByText('activated')).toBeInTheDocument()

    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Payment Plans' }), { button: 0 })
    await user.click(await screen.findByRole('button', { name: 'More options' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Pause plan' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    // The pin reads "paused" without a reload (the Plans tab's own list reads it too).
    await waitFor(() => expect(screen.queryByText('activated')).not.toBeInTheDocument(), {
      timeout: 4000,
    })
    expect(screen.getAllByText('paused').length).toBeGreaterThan(0)
  })

  it('the plan’s money keys are told they are out of date, the ledger’s among them', async () => {
    server.planCreated = true
    const user = userEvent.setup()
    const { queryClient } = mountPage()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    await screen.findByText('activated')

    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Payment Plans' }), { button: 0 })
    await user.click(await screen.findByRole('button', { name: 'More options' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Pause plan' }))

    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.balance('p-1') })
    )
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.patients.summary('p-1') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.paymentPlans.all })
  })
})

// The app's own QueryClient keeps an answer for 30 seconds before it asks again and holds an unused one
// for five minutes (`app/providers.tsx`); the test client asks every time. Several money screens
// (a one-time payment, Create invoice, the daily report) do not invalidate the side pin, so the pin has
// to read afresh each time the page opens, as it always did: a remembered "No active plans." must not
// be shown as the plan list of a patient who has a plan now.
describe('with the app’s own cache settings', () => {
  const summaryReads = () =>
    vi.mocked(api.get).mock.calls.filter(([url]) => url === '/api/patients/p-1/summary').length

  it('the side pin reads its summary afresh each time the patient page opens', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 30_000, gcTime: 5 * 60_000, retry: false } },
    })
    const page = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/patients/p-1?tab=ledger']}>
          <PatientDetailContent patient={patient()} />
        </MemoryRouter>
      </QueryClientProvider>
    )

    const first = render(page())
    expect(await screen.findByText('No active plans.')).toBeInTheDocument()
    first.unmount()
    expect(summaryReads()).toBe(1)

    // A plan was made on another screen meanwhile; the page is opened again a moment later.
    server.planCreated = true
    render(page())

    expect(await screen.findByText('fixed plan')).toBeInTheDocument()
    expect(screen.queryByText('No active plans.')).not.toBeInTheDocument()
    expect(summaryReads()).toBe(2)
  })

  // A Doctor holds no payments access: the server refuses the summary (403) and the pin shows no money
  // for that role anyway. The read used to be asked once; the app's client asks a failed read once more,
  // which for a refusal is a second refusal.
  it('asks only once when the server refuses it (a permission is not a hiccup)', async () => {
    vi.mocked(api.get).mockImplementation((async (url: string) => {
      if (url === '/api/patients/p-1/summary') {
        return { success: false, error: 'Unauthorized', httpStatus: 403 }
      }
      return { success: true, data: url.endsWith('/ledger') ? LEDGER_SETTLED : [] }
    }) as never)
    const client = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 30_000, gcTime: 5 * 60_000, retry: 1, retryDelay: 0 },
      },
    })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/patients/p-1?tab=ledger']}>
          <PatientDetailContent patient={patient()} />
        </MemoryRouter>
      </QueryClientProvider>
    )

    // Wait through the testing library's own helpers (they wrap the page's updates in act), never a raw sleep:
    // the ledger is drawn, and the summary has given up for good. With a retry left, the failed read would
    // be asked a second time (there is no pause between tries) before the query reaches that last state,
    // so reaching it with one read behind it is what "asks only once" means.
    expect(await screen.findByText("You're settled")).toBeInTheDocument()
    await waitFor(() => {
      const summary = client.getQueryState(queryKeys.patients.summary('p-1'))
      expect(summary?.status).toBe('error')
      expect(summary?.fetchStatus).toBe('idle')
    })
    expect(client.isFetching()).toBe(0)
    expect(summaryReads()).toBe(1)
  })
})

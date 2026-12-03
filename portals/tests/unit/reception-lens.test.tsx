/**
 * Task 8.1 — the reception lens: "Create invoice" for a visit that came without an estimate, and
 * "Collect Payment" that works.
 * See project-docs/production-walkthrough/register.md (P2-15, P2-27, P2-30).
 *
 * The day's list shows each visit with ONE invoice, chosen by the server by what can still be done with
 * it (`estimateInvoiceId` and `estimateInvoiceStatus`: the newest issued or part-paid one, else a draft,
 * else the newest paid one, never a void one). The lens picks its buttons from THAT invoice's own
 * status, not only from the visit's `estimateStatus`:
 *
 *  • no invoice, the patient has arrived, nobody is waiting for the doctor → Create invoice;
 *  • an issued or part-paid invoice → View invoice and Collect Payment (Receive Payment on that invoice;
 *    it used to open the estimate's confirm, which refuses an issued invoice, so the button never worked);
 *  • a draft (the doctor's estimate, or what a split confirm left behind) → View estimate and
 *    Confirm & pay, never Collect Payment (a draft has nothing to collect on).
 *
 * The lens is real. The sheets and dialogs it opens are probes that record what they are handed.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getReceptionWorklist: vi.fn(),
  cancelEstimate: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
// The appointment types the clinic has set up (the lens writes a visit's type as the clinic did).
const lookup = vi.hoisted(() => ({
  rows: [] as Array<{ name: string; displayName: string | null }>,
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: lookup.rows, isLoading: false, error: null }),
}))

// Neighbouring sheets are not under test: probes that show what the lens hands them.
vi.mock('@/features/payment-plans/components/payment-plan-sheet', () => ({
  PaymentPlanSheet: () => null,
}))
vi.mock('@/features/payments/components/invoice-view-sheet', () => ({
  InvoiceViewSheet: (props: { open: boolean; invoiceId: string | null }) =>
    props.open ? <div data-testid="invoice-view">invoice-view:{props.invoiceId}</div> : null,
}))
vi.mock('@/features/activity/components/confirm-estimate-sheet', () => ({
  ConfirmEstimateSheet: (props: { appointmentId: string; estimateInvoiceId: string | null }) => (
    <div data-testid="confirm-probe">
      confirm:{props.appointmentId}:{String(props.estimateInvoiceId)}
    </div>
  ),
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: (props: { open: boolean; patientName?: string; appointmentId?: string }) =>
    props.open ? (
      <div data-testid="cancel-probe">
        cancel:{props.patientName}:{String(props.appointmentId)}
      </div>
    ) : null,
}))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: (props: {
    open: boolean
    patientId: string
    invoiceId?: string
    appointmentId?: string
    linkAppointmentId?: string
    planId?: string
    onPosted?: () => void
    onOpenChange: (open: boolean) => void
  }) =>
    props.open ? (
      <div data-testid="receive-probe">
        <span>patient:{props.patientId}</span>
        <span>invoice:{String(props.invoiceId)}</span>
        <span>appointment:{String(props.appointmentId)}</span>
        <span>link:{String(props.linkAppointmentId)}</span>
        <button type="button" onClick={() => props.onPosted?.()}>
          probe: payment posted
        </button>
        <button type="button" onClick={() => props.onOpenChange(false)}>
          probe: close receive
        </button>
      </div>
    ) : null,
}))
vi.mock('@/features/payments/components/one-time-payment-sheet', () => ({
  OneTimePaymentSheet: (props: {
    open: boolean
    invoiceForVisitId?: string
    presetPatientId?: string
    visitPaidTotal?: number | null
    onSuccess?: () => void
    onStale?: () => void
    onOpenChange: (open: boolean) => void
  }) =>
    props.open ? (
      <div data-testid="create-invoice-probe">
        <span>visit:{String(props.invoiceForVisitId)}</span>
        <span>patient:{String(props.presetPatientId)}</span>
        <span>paid:{String(props.visitPaidTotal)}</span>
        <button type="button" onClick={() => props.onSuccess?.()}>
          probe: invoice created
        </button>
        <button type="button" onClick={() => props.onStale?.()}>
          probe: list is stale
        </button>
        <button type="button" onClick={() => props.onOpenChange(false)}>
          probe: close sheet
        </button>
      </div>
    ) : null,
}))

import { toast } from 'sonner'
import { ReceptionLens } from '@/features/activity/components/reception-lens'
import { EstimateBadge } from '@/features/activity/components/shared'
import { getReceptionWorklist, routeVisit, type WorklistVisit } from '@/lib/actions/worklist'
import { formatCurrency } from '@/shared/utils/currency'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

let n = 0
/**
 * Today, already begun: this morning's 00:00:00.001 (never "an hour ago", which is yesterday just after
 * midnight). The rows are today's visits: the lens draws Cancel Visit by the rule Appointment Details uses
 * (`appointmentAccess`), which keeps a non-administrator's hands off a past day, so a fixed date in the
 * past would make these rows lose the button on the day the suite runs, not on the day it was written.
 */
const startedToday = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 1)
  return d.toISOString()
}
/** One of the day's visits as the server lists it: arrived, no invoice, nothing paid. */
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

/** A visit that has this invoice as the one the server chose for it. */
const invoiced = (name: string, status: string, over: Partial<WorklistVisit> = {}) =>
  visit(name, {
    estimateStatus: 'invoiced',
    estimateInvoiceId: `inv-of-${name}`,
    estimateTotal: 15000,
    estimateInvoiceStatus: status,
    ...over,
  })

/** The fields of a visit whose chosen invoice has this status (what `invoiced` adds to a visit). */
const invoicedFields = (status: string): Partial<WorklistVisit> => ({
  estimateStatus: 'invoiced',
  estimateInvoiceId: 'inv-of-visit',
  estimateTotal: 15000,
  estimateInvoiceStatus: status,
})

async function renderLens(visits: WorklistVisit[]) {
  vi.mocked(getReceptionWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-11-11', visits },
  } as never)
  renderWithRouter(<ReceptionLens date="2026-11-11" />)
  await screen.findByText(visits[0].patientName)
}

/** The card of one visit, found through its patient's name. */
const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

const button = (row: HTMLElement, label: string | RegExp) =>
  within(row).queryByRole('button', { name: label })

describe('the Create invoice button', () => {
  it('Create invoice shows by the rule and not otherwise', async () => {
    const offered = [
      visit('Arrived Ama'),
      visit('Seated Kofi', { status: 'in_chair' }),
      // A visit stamped "invoiced" whose only invoice was voided: the server no longer chooses it
      // (void is ignored by the ranking), so the visit has none and can be billed again.
      visit('Reopened Nana', { estimateStatus: 'invoiced' }),
    ]
    const refused: Array<[WorklistVisit, string]> = [
      [visit('Booked Efua', { status: 'scheduled' }), 'has not arrived yet (scheduled)'],
      [visit('Confirmed Yaw', { status: 'confirmed' }), 'has not arrived yet (confirmed)'],
      [
        visit('Waiting Esi', { requiresEstimate: true, estimateStatus: 'awaiting_estimate' }),
        'is waiting for the doctor’s estimate',
      ],
      [invoiced('Invoiced Kwame', 'issued'), 'already has an invoice'],
      [
        visit('Quoted Abena', {
          requiresEstimate: true,
          estimateStatus: 'estimate_ready',
          estimateInvoiceId: 'inv-draft',
          estimateTotal: 15000,
          estimateInvoiceStatus: 'draft',
        }),
        'has an estimate ready',
      ],
      [
        visit('Standalone Pat', {
          type: 'estimate',
          status: 'none',
          requiresEstimate: true,
          estimateStatus: 'estimate_ready',
          estimateInvoiceId: 'inv-standalone',
          estimateTotal: 9000,
          estimateInvoiceStatus: 'draft',
        }),
        'is a standalone estimate, not a visit',
      ],
      // The rule names the type as well as the status: an estimate row is never a visit to invoice,
      // whatever its status would say.
      [
        visit('Odd Estimate', { type: 'estimate', status: 'checked_in' }),
        'is an estimate row, not a visit, whatever its status says',
      ],
    ]
    await renderLens([...offered, ...refused.map(([v]) => v)])

    for (const v of offered) {
      expect(button(rowOf(v.patientName), /create invoice/i), v.patientName).toBeInTheDocument()
    }
    for (const [v, why] of refused) {
      expect(
        button(rowOf(v.patientName), /create invoice/i),
        `${v.patientName} ${why}`
      ).not.toBeInTheDocument()
    }
  })

  it('opens the sheet for that visit and its patient, told what was paid at check-in', async () => {
    const user = userEvent.setup()
    const v = visit('Arrived Ama', { visitPaidTotal: 10000 })
    await renderLens([v])

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /create invoice/i }))

    const probe = await screen.findByTestId('create-invoice-probe')
    expect(probe).toHaveTextContent(`visit:${v.appointmentId}`)
    expect(probe).toHaveTextContent(`patient:${v.patientId}`)
    expect(probe).toHaveTextContent('paid:10000')
  })

  it('hands the sheet null, not 0, when the viewer may not read payments', async () => {
    const user = userEvent.setup()
    await renderLens([visit('Arrived Ama', { visitPaidTotal: null })])

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /create invoice/i }))

    expect(await screen.findByTestId('create-invoice-probe')).toHaveTextContent('paid:null')
  })

  it('reloads the day’s list and closes the sheet once the invoice is created', async () => {
    const user = userEvent.setup()
    await renderLens([visit('Arrived Ama')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /create invoice/i }))
    await user.click(await screen.findByRole('button', { name: 'probe: invoice created' }))

    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
    await waitFor(() =>
      expect(screen.queryByTestId('create-invoice-probe')).not.toBeInTheDocument()
    )
  })

  it('reloads the list when the server says it is out of date, so the row shows what is true now', async () => {
    const user = userEvent.setup()
    await renderLens([visit('Arrived Ama')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /create invoice/i }))
    await user.click(await screen.findByRole('button', { name: 'probe: list is stale' }))

    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
  })

  it('closing the sheet without creating anything leaves the list alone', async () => {
    const user = userEvent.setup()
    await renderLens([visit('Arrived Ama')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /create invoice/i }))
    await user.click(await screen.findByRole('button', { name: 'probe: close sheet' }))

    await waitFor(() =>
      expect(screen.queryByTestId('create-invoice-probe')).not.toBeInTheDocument()
    )
    expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBe(before)
  })
})

describe('a void invoice', () => {
  it('is ignored by the ranking: the visit offers Create invoice again, and nothing to collect on', async () => {
    // The server never chooses a void invoice for a visit. If one ever reached the lens, it must not
    // be offered for payment.
    await renderLens([invoiced('Voided Nana', 'void')])

    const row = rowOf('Voided Nana')
    expect(button(row, /create invoice/i)).toBeInTheDocument()
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
    expect(button(row, /view invoice/i)).not.toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).not.toBeInTheDocument()
  })

  it.each(['void', 'written_off'])('and so is a %s one', async (status) => {
    await renderLens([invoiced('Gone Nana', status)])

    expect(button(rowOf('Gone Nana'), /collect payment/i)).not.toBeInTheDocument()
  })
})

describe('Collect Payment', () => {
  it('Collect Payment opens a Receive Payment probe with invoiceId', async () => {
    // On the visit's invoice, for the patient, and the visit is named without this being a check-in.
    const user = userEvent.setup()
    const v = invoiced('Invoiced Kwame', 'issued')
    await renderLens([v])

    await user.click(
      within(rowOf('Invoiced Kwame')).getByRole('button', { name: /collect payment/i })
    )

    const probe = await screen.findByTestId('receive-probe')
    expect(probe).toHaveTextContent(`patient:${v.patientId}`)
    expect(probe).toHaveTextContent('invoice:inv-of-Invoiced Kwame')
    // `appointmentId` would make the dialog treat this as a check-in: no receipt.
    expect(probe).toHaveTextContent('appointment:undefined')
    // The payment still names the visit (`linkAppointmentId`), so what the visit was paid adds up.
    expect(probe).toHaveTextContent(`link:${v.appointmentId}`)
  })

  it('does not open the estimate’s confirm (which refuses an invoice that is already issued)', async () => {
    const user = userEvent.setup()
    await renderLens([invoiced('Invoiced Kwame', 'issued')])

    await user.click(
      within(rowOf('Invoiced Kwame')).getByRole('button', { name: /collect payment/i })
    )

    expect(screen.queryByTestId('confirm-probe')).not.toBeInTheDocument()
  })

  it.each([
    ['issued'],
    ['partially_paid'],
    ['sent'],
  ])('is offered for an invoice that is %s, with View invoice beside it', async (status) => {
    await renderLens([invoiced('Owing Ama', status)])

    const row = rowOf('Owing Ama')
    expect(button(row, /collect payment/i)).toBeInTheDocument()
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).not.toBeInTheDocument()
  })

  it('reloads the day’s list once the payment is posted', async () => {
    const user = userEvent.setup()
    await renderLens([invoiced('Invoiced Kwame', 'issued')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(
      within(rowOf('Invoiced Kwame')).getByRole('button', { name: /collect payment/i })
    )
    await user.click(await screen.findByRole('button', { name: 'probe: payment posted' }))

    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
  })

  it('keeps a visit whose invoice is already paid on the list (P2-208): looked at, never collected on', async () => {
    await renderLens([visit('Arrived Ama'), invoiced('Paid Kwame', 'paid')])

    const row = rowOf('Paid Kwame')
    expect(within(row).getByText('Paid')).toBeInTheDocument()
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).not.toBeInTheDocument()
  })
})

describe('a draft estimate', () => {
  it('is viewed and confirmed, never collected on: an estimate ready offers View estimate, Confirm & pay and Cancel Estimate', async () => {
    await renderLens([
      visit('Quoted Abena', {
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-draft',
        estimateTotal: 15000,
        estimateInvoiceStatus: 'draft',
      }),
    ])

    const row = rowOf('Quoted Abena')
    expect(button(row, /view estimate/i)).toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).toBeInTheDocument()
    expect(button(row, /cancel estimate/i)).toBeInTheDocument()
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
    expect(button(row, /create invoice/i)).not.toBeInTheDocument()
  })

  it('after a split confirm and payment of the issued part the lens offers the remainder as Confirm & pay', async () => {
    // The part reception accepted was issued and has been paid; the lines it left out are a new draft
    // on the same visit, which the visit still reads "invoiced". The server chooses that draft now.
    // The lens used to call it "Collect Payment", which has nothing to collect on a draft.
    const user = userEvent.setup()
    const remainder = visit('Split Efua', {
      estimateStatus: 'invoiced',
      estimateInvoiceId: 'inv-remainder',
      estimateTotal: 6000,
      estimateInvoiceStatus: 'draft',
    })
    await renderLens([remainder])

    const row = rowOf('Split Efua')
    expect(button(row, /collect payment/i)).not.toBeInTheDocument()
    expect(button(row, /view estimate/i)).toBeInTheDocument()
    // Cancelling it would send a visit that is already invoiced back to "awaiting estimate".
    expect(button(row, /cancel estimate/i)).not.toBeInTheDocument()

    await user.click(within(row).getByRole('button', { name: /confirm & pay/i }))
    expect(await screen.findByTestId('confirm-probe')).toHaveTextContent(
      `confirm:${remainder.appointmentId}:inv-remainder`
    )
  })

  it('shows View estimate for a draft, and View invoice for an invoice that is issued', async () => {
    await renderLens([
      visit('Quoted Abena', {
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-draft',
        estimateTotal: 15000,
        estimateInvoiceStatus: 'draft',
      }),
      invoiced('Invoiced Kwame', 'issued'),
    ])

    expect(button(rowOf('Quoted Abena'), /view invoice/i)).not.toBeInTheDocument()
    expect(button(rowOf('Invoiced Kwame'), /view estimate/i)).not.toBeInTheDocument()
  })
})

describe('the badge', () => {
  it('the badge reads for partially_paid', async () => {
    // "Partially paid": the words every other screen uses for the status the server spells `partially_paid`.
    await renderLens([invoiced('Owing Ama', 'partially_paid')])

    expect(within(rowOf('Owing Ama')).getByText('Partially paid')).toBeInTheDocument()
  })

  it('still reads it for the shorter spelling the old rows used', () => {
    const { container } = renderWithRouter(
      <EstimateBadge visit={invoiced('Owing Ama', 'partial')} />
    )
    expect(container).toHaveTextContent('Partially paid')
    expect(container).not.toHaveTextContent('Partially Paid')
  })

  it('reads Paid for a paid invoice', () => {
    const { container } = renderWithRouter(<EstimateBadge visit={invoiced('Paid Ama', 'paid')} />)
    expect(container).toHaveTextContent('Paid')
    expect(container).not.toHaveTextContent('Partially')
  })

  // Task 8.10 (OBS-6): the badge said "Treatment blocked — unpaid", but the treatment gate only LOGS by
  // default (`treatment_gate.mode` is `log`) and never blocks anything. The server still flags a visit
  // whose estimate is not funded; the badge now says only that, which is true in every mode.
  it("an unpaid estimate reads 'Unpaid estimate', never 'Treatment blocked'", async () => {
    await renderLens([
      invoiced('Owing Ama', 'issued', {
        treatmentBlocked: true,
        treatmentBlockedReason: 'INV-0042 has GH₵150.00 unpaid',
      }),
      invoiced('Owing Efua', 'issued', { treatmentBlocked: true }),
      invoiced('Funded Kofi', 'issued', { treatmentBlocked: false }),
    ])

    const badge = within(rowOf('Owing Ama')).getByText('Unpaid estimate')
    expect(rowOf('Owing Ama')).not.toHaveTextContent(/treatment blocked/i)
    // The tooltip is unchanged: the server's own reason, else the default sentence.
    expect(badge).toHaveAttribute('title', 'INV-0042 has GH₵150.00 unpaid')
    expect(within(rowOf('Owing Efua')).getByText('Unpaid estimate')).toHaveAttribute(
      'title',
      'Treatment cannot start until a payment or payment plan is recorded'
    )
    // A visit whose estimate is funded has no such badge.
    expect(rowOf('Funded Kofi')).not.toHaveTextContent(/unpaid estimate/i)
    expect(document.body).not.toHaveTextContent(/treatment blocked/i)
  })
})

// Task 8.9 (P2-06): the day's lists now name a doctor made by Add specialist, and the server sends the
// doctor's display name already titled ("Dr. Mathias Elorm", `doctorDisplayName`). The lens must not say
// "Dr." twice — for the titled name the server sends now, and for the bare one an older answer (or a doctor
// whose login name has no title) carries. Task 8.22-F (P2-235): it uses the portal's ONE title rule
// (`withDoctorTitle`), so a name that already starts with another title ("Mr Dan") stays as it was typed
// instead of reading "Dr. Mr Dan", and a title written without its dot ("Dr Mathias") is kept as typed,
// as it is on every other screen and in every text.
describe('the doctor on a visit', () => {
  it('is titled once, whether or not the server already titled it', async () => {
    await renderLens([
      visit('Titled Ama', { doctorName: 'Dr. Mathias Elorm' }),
      visit('Bare Ama', { doctorName: 'Mathias Elorm' }),
      visit('Spaced Ama', { doctorName: 'Dr Mathias Elorm' }),
    ])

    expect(rowOf('Titled Ama').textContent).toContain(' · Dr. Mathias Elorm')
    expect(rowOf('Bare Ama').textContent).toContain(' · Dr. Mathias Elorm')
    expect(rowOf('Spaced Ama').textContent).toContain(' · Dr Mathias Elorm')
    for (const name of ['Titled Ama', 'Bare Ama', 'Spaced Ama']) {
      expect(rowOf(name).textContent, name).not.toMatch(/Dr\.? Dr/)
    }
  })

  it('keeps a name that already starts with another title as it was typed (Task 8.22-F, P2-235)', async () => {
    await renderLens([
      visit('Mister Ama', { doctorName: 'Mr Dan' }),
      visit('Professor Ama', { doctorName: 'Prof. Kofi Mensah' }),
      visit('Drew Ama', { doctorName: 'Drew Mensah' }),
    ])

    expect(rowOf('Mister Ama').textContent).toContain(' · Mr Dan')
    expect(rowOf('Mister Ama').textContent).not.toContain('Dr. Mr')
    expect(rowOf('Professor Ama').textContent).toContain(' · Prof. Kofi Mensah')
    expect(rowOf('Professor Ama').textContent).not.toContain('Dr. Prof')
    // "Drew" is a name, not a title: it still gets one.
    expect(rowOf('Drew Ama').textContent).toContain(' · Dr. Drew Mensah')
  })

  it('says nothing of a doctor when the server names none', async () => {
    await renderLens([visit('Nobody Ama', { doctorName: null })])

    expect(rowOf('Nobody Ama').textContent).not.toContain('Dr.')
  })
})

describe('what the visit paid', () => {
  // Task 8.22-E-8 (P2-226): the figure is what was RECEIVED against the visit at check-in, and a payment plan's
  // installment taken there counts too. "Paid at check-in" read as if the visit's fee had been paid, while
  // Create invoice stayed offered; "received" is true of both.
  it('says what was received at check-in on a visit that has no invoice yet', async () => {
    await renderLens([visit('Arrived Ama', { visitPaidTotal: 10000 })])

    expect(rowOf('Arrived Ama')).toHaveTextContent(`${formatCurrency(10000)} received at check-in`)
    expect(rowOf('Arrived Ama')).not.toHaveTextContent(/paid at check-in/i)
  })

  it('keeps the figure and offers Create invoice as before: what was received is not the visit’s fee', async () => {
    await renderLens([visit('Arrived Ama', { visitPaidTotal: 1000 })])

    const row = rowOf('Arrived Ama')
    expect(row).toHaveTextContent(`${formatCurrency(1000)} received at check-in`)
    expect(button(row, /create invoice/i)).toBeInTheDocument()
  })

  it.each([
    ['nothing was paid', 0],
    ['the viewer may not read payments (null)', null],
  ])('says nothing when %s, and never a zero', async (_what, visitPaidTotal) => {
    await renderLens([visit('Arrived Ama', { visitPaidTotal })])

    expect(rowOf('Arrived Ama')).not.toHaveTextContent(/(paid|received) at check-in/i)
    expect(rowOf('Arrived Ama')).not.toHaveTextContent(formatCurrency(0))
  })

  it('says nothing once the visit has an invoice: the invoice has its own figures', async () => {
    await renderLens([invoiced('Invoiced Kwame', 'issued', { visitPaidTotal: 10000 })])

    expect(rowOf('Invoiced Kwame')).not.toHaveTextContent(/(paid|received) at check-in/i)
  })
})

describe('Cancel Visit', () => {
  it('hands the dialog the visit, so it can say what was paid for it', async () => {
    const user = userEvent.setup()
    const v = visit('Arrived Ama', { visitPaidTotal: 10000 })
    await renderLens([v])

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /cancel visit/i }))

    expect(await screen.findByTestId('cancel-probe')).toHaveTextContent(
      `cancel:Arrived Ama:${v.appointmentId}`
    )
  })

  it('does not ask the dialog to read what was paid when the viewer may not read payments', async () => {
    const user = userEvent.setup()
    await renderLens([visit('Arrived Ama', { visitPaidTotal: null })])

    await user.click(within(rowOf('Arrived Ama')).getByRole('button', { name: /cancel visit/i }))

    expect(await screen.findByTestId('cancel-probe')).toHaveTextContent(
      'cancel:Arrived Ama:undefined'
    )
  })
})

/**
 * Task 8.8 (P2-24): a completed visit stays on the reception's day list, in a Done section after the
 * visits still to do. A Done row is for the bill only: it keeps "View Ledger" and the billing buttons
 * (View invoice, Collect Payment, Create invoice when nothing was raised), and shows no Cancel Visit,
 * no Cancel Estimate and no "Send to doctor". A completed, paid visit is listed like any other, and the
 * header counts exactly the rows listed. (An ACTIVE visit whose invoice is paid is listed too since Task
 * 8.22-C, P2-208: among the visits still to do, with Mark completed.)
 */
describe('the Done section (P2-24)', () => {
  afterEach(() => {
    lookup.rows = []
  })

  const done = (name: string, over: Partial<WorklistVisit> = {}) =>
    visit(name, { status: 'completed', ...over })

  it('a completed visit is under Done with no Cancel Visit', async () => {
    await renderLens([visit('Arrived Ama'), done('Done Kofi')])

    expect(screen.getByText('Done (1)')).toBeInTheDocument()
    const row = rowOf('Done Kofi')
    expect(within(row).getByText('Completed')).toBeInTheDocument()
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
    expect(button(row, /cancel estimate/i)).not.toBeInTheDocument()
    expect(button(rowOf('Arrived Ama'), /cancel visit/i)).toBeInTheDocument()
    // Done comes after the visits to do.
    expect(
      screen.getByText('Arrived Ama').compareDocumentPosition(screen.getByText('Done (1)')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      screen.getByText('Done (1)').compareDocumentPosition(screen.getByText('Done Kofi')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('a Done row without an invoice offers Create invoice and View Ledger, never Cancel Visit', async () => {
    const v = done('Done Kofi', { visitPaidTotal: 0 })
    await renderLens([v])

    const row = rowOf('Done Kofi')
    expect(button(row, /create invoice/i)).toBeInTheDocument()
    expect(within(row).getByRole('link', { name: /view ledger/i })).toHaveAttribute(
      'href',
      `/patients/${v.patientId}?tab=ledger`
    )
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
    expect(within(row).queryByTitle('Send to doctor for an estimate')).not.toBeInTheDocument()
  })

  it('Create invoice on a Done row opens the sheet for that visit', async () => {
    const user = userEvent.setup()
    const v = done('Done Kofi', { visitPaidTotal: 10000 })
    await renderLens([v])

    await user.click(within(rowOf('Done Kofi')).getByRole('button', { name: /create invoice/i }))

    const probe = await screen.findByTestId('create-invoice-probe')
    expect(probe).toHaveTextContent(`visit:${v.appointmentId}`)
    expect(probe).toHaveTextContent('paid:10000')
  })

  it('a completed, paid visit is listed under Done', async () => {
    await renderLens([
      visit('Arrived Ama'),
      invoiced('Paid Kwame', 'paid', { status: 'completed' }),
    ])

    // A completed, paid visit goes under Done (an active one with a paid invoice stays among the visits
    // to do: P2-208).
    expect(screen.getByRole('link', { name: 'Paid Kwame' })).toBeInTheDocument()
    expect(screen.getByText('Done (1)')).toBeInTheDocument()
    expect(within(rowOf('Paid Kwame')).getByText('Paid')).toBeInTheDocument()
    expect(button(rowOf('Paid Kwame'), /collect payment/i)).not.toBeInTheDocument()
    expect(button(rowOf('Paid Kwame'), /create invoice/i)).not.toBeInTheDocument()
  })

  it('an active visit whose invoice is paid stays on the list among the visits to do, not under Done (P2-208)', async () => {
    await renderLens([visit('Arrived Ama'), invoiced('Paid Kwame', 'paid')])

    expect(screen.getByRole('link', { name: 'Paid Kwame' })).toBeInTheDocument()
    expect(screen.queryByText(/Done \(/)).not.toBeInTheDocument()
  })

  it('a Done row with an open invoice keeps View invoice and Collect Payment', async () => {
    await renderLens([invoiced('Owing Kofi', 'issued', { status: 'completed' })])

    const row = rowOf('Owing Kofi')
    expect(button(row, /view invoice/i)).toBeInTheDocument()
    expect(button(row, /collect payment/i)).toBeInTheDocument()
    expect(button(row, /create invoice/i)).not.toBeInTheDocument()
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
  })

  it('a Done row with a draft estimate keeps View estimate and Confirm & pay, but cannot cancel it', async () => {
    await renderLens([
      done('Quoted Abena', {
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-draft',
        estimateTotal: 15000,
        estimateInvoiceStatus: 'draft',
      }),
    ])

    const row = rowOf('Quoted Abena')
    expect(button(row, /view estimate/i)).toBeInTheDocument()
    expect(button(row, /confirm & pay/i)).toBeInTheDocument()
    expect(button(row, /cancel estimate/i)).not.toBeInTheDocument()
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
  })

  it('a Done row shows no "Unpaid estimate" badge (the treatment is over)', async () => {
    await renderLens([
      invoiced('Owing Kofi', 'issued', { status: 'completed', treatmentBlocked: true }),
      invoiced('Owing Ama', 'issued', { treatmentBlocked: true }),
    ])

    expect(rowOf('Owing Ama')).toHaveTextContent(/unpaid estimate/i)
    expect(rowOf('Owing Kofi')).not.toHaveTextContent(/unpaid estimate/i)
  })

  it('a Done row whose estimate was never made still keeps View Ledger, and cannot raise an invoice', async () => {
    // Completed while the doctor's estimate was still awaited: the server would refuse an invoice
    // (ESTIMATE_PENDING), so none is offered; the ledger link stays, and a visit still to do is unchanged.
    await renderLens([
      done('Odd Done', { requiresEstimate: true, estimateStatus: 'awaiting_estimate' }),
      visit('Waiting Esi', { requiresEstimate: true, estimateStatus: 'awaiting_estimate' }),
    ])

    const row = rowOf('Odd Done')
    expect(within(row).getByRole('link', { name: /view ledger/i })).toBeInTheDocument()
    expect(button(row, /create invoice/i)).not.toBeInTheDocument()
    expect(button(row, /cancel visit/i)).not.toBeInTheDocument()
    expect(within(rowOf('Waiting Esi')).queryByRole('link', { name: /view ledger/i })).toBeNull()
  })

  it('a Done row with a ready estimate shows View Ledger once, beside its billing buttons', async () => {
    await renderLens([
      done('Quoted Abena', {
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-draft',
        estimateTotal: 15000,
        estimateInvoiceStatus: 'draft',
      }),
    ])

    const row = rowOf('Quoted Abena')
    expect(within(row).getAllByRole('link', { name: /view ledger/i })).toHaveLength(1)
    expect(button(row, /confirm & pay/i)).toBeInTheDocument()
  })

  it('the header count equals the rows listed', async () => {
    await renderLens([
      visit('Arrived Ama'),
      visit('Seated Kofi', { status: 'in_chair' }),
      // Listed among the visits to do: its invoice is paid, and the visit is still active (P2-208).
      invoiced('Paid Kwame', 'paid'),
      done('Done Efua'),
      // Listed under Done whether paid or not.
      invoiced('Done Paid Yaw', 'paid', { status: 'completed' }),
    ])

    expect(screen.getByText(/3 visits · 2 done/)).toBeInTheDocument()
    const listed = screen
      .getAllByRole('link')
      .filter((a) => a.getAttribute('href')?.startsWith('/patients/'))
      .map((a) => a.textContent)
    // The patient links are the ledger links' siblings: names only, one per listed row.
    const names = listed.filter((text) => !/ledger/i.test(text ?? ''))
    expect(names.sort()).toEqual(
      ['Arrived Ama', 'Seated Kofi', 'Paid Kwame', 'Done Efua', 'Done Paid Yaw'].sort()
    )
  })

  it('a day with nothing to list says there are no visits, not an empty list', async () => {
    vi.mocked(getReceptionWorklist).mockResolvedValue({
      success: true,
      data: { date: '2026-11-11', visits: [] },
    } as never)
    renderWithRouter(<ReceptionLens date="2026-11-11" />)

    expect(await screen.findByText(/No visits for this day/)).toBeInTheDocument()
    expect(screen.getByText(/0 visits/)).toBeInTheDocument()
  })

  it('estimates ready are counted among the visits to do, not among the Done', async () => {
    await renderLens([
      visit('Quoted Abena', {
        requiresEstimate: true,
        estimateStatus: 'estimate_ready',
        estimateInvoiceId: 'inv-draft',
        estimateTotal: 15000,
        estimateInvoiceStatus: 'draft',
      }),
      done('Odd Done', { requiresEstimate: true, estimateStatus: 'estimate_ready' }),
    ])

    expect(screen.getByText('1 estimate ready')).toBeInTheDocument()
  })

  it("shows a visit's type as the clinic wrote it, not the stored name", async () => {
    lookup.rows = [{ name: 'check_up', displayName: 'Check-up' }]
    await renderLens([
      visit('Arrived Ama', { type: 'check_up' }),
      done('Done Kofi', { type: 'check_up' }),
    ])

    for (const name of ['Arrived Ama', 'Done Kofi']) {
      expect(rowOf(name)).toHaveTextContent('Check-up')
      expect(rowOf(name)).not.toHaveTextContent('check_up')
    }
  })
})

/**
 * Task 8.21-B, B-3 (register P2-163): "Send to doctor for an estimate" is for a visit that has no invoice.
 *
 * After Create invoice (INV-2026-00010 part paid) the row still drew the icon, and pressing it put the visit
 * back to `awaiting_estimate`, took View invoice and Collect Payment off the row and gave the doctor Create
 * estimate again, which bills the visit a second time. The icon is drawn only while the visit has no invoice
 * that is live (`hasInvoice`: not void, not written off), and a server that refuses the call anyway (the list
 * on screen was out of date) is shown its sentence and the list is read again.
 */
describe('Send to doctor for an estimate (P2-163)', () => {
  const SEND = 'Send to doctor for an estimate'

  it('is offered for an arrived visit that has no invoice and no estimate routed yet', async () => {
    await renderLens([visit('Arrived Ama'), visit('Seated Kofi', { status: 'in_chair' })])

    expect(within(rowOf('Arrived Ama')).getByTitle(SEND)).toBeInTheDocument()
    expect(within(rowOf('Seated Kofi')).getByTitle(SEND)).toBeInTheDocument()
  })

  it.each([
    ['issued', 'an issued invoice'],
    ['partially_paid', 'a part-paid invoice (Create invoice left GHS 150 owing)'],
    ['draft', 'a draft estimate'],
  ])('is not drawn for a visit with %s', async (status, _why) => {
    await renderLens([invoiced('Invoiced Yaw', status)])

    const row = rowOf('Invoiced Yaw')
    expect(within(row).queryByTitle(SEND)).not.toBeInTheDocument()
    // The row still has what the visit needs next: it can still be looked at and paid.
    expect(within(row).getByRole('link', { name: /view ledger/i })).toBeInTheDocument()
  })

  it('is not drawn for a paid invoice either (a Done row, where a paid invoice is listed)', async () => {
    await renderLens([visit('Done Kofi', { status: 'completed', ...invoicedFields('paid') })])

    expect(within(rowOf('Done Kofi')).queryByTitle(SEND)).not.toBeInTheDocument()
  })

  it.each([
    'void',
    'written_off',
  ])('is still drawn when the only invoice is %s: that is no invoice', async (status) => {
    await renderLens([invoiced('Reopened Nana', status)])

    expect(within(rowOf('Reopened Nana')).getByTitle(SEND)).toBeInTheDocument()
  })

  it('is not drawn once the visit has been sent to the doctor (as before)', async () => {
    await renderLens([
      visit('Waiting Esi', { requiresEstimate: true, estimateStatus: 'awaiting_estimate' }),
      visit('Seen Yaw', { requiresEstimate: true, estimateStatus: null }),
    ])

    expect(within(rowOf('Waiting Esi')).queryByTitle(SEND)).not.toBeInTheDocument()
    expect(within(rowOf('Seen Yaw')).queryByTitle(SEND)).not.toBeInTheDocument()
  })

  it('is not drawn for a visit the patient has not reached, or for a completed one (as before)', async () => {
    await renderLens([
      visit('Booked Efua', { status: 'scheduled' }),
      visit('Done Kofi', { status: 'completed' }),
    ])

    expect(within(rowOf('Booked Efua')).queryByTitle(SEND)).not.toBeInTheDocument()
    expect(within(rowOf('Done Kofi')).queryByTitle(SEND)).not.toBeInTheDocument()
  })

  it('sends the visit to the doctor, says so, and reads the list again', async () => {
    const user = userEvent.setup()
    const v = visit('Arrived Ama')
    vi.mocked(routeVisit).mockResolvedValue({
      success: true,
      data: { requiresEstimate: true },
    } as never)
    await renderLens([v])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(within(rowOf('Arrived Ama')).getByTitle(SEND))

    await waitFor(() => expect(routeVisit).toHaveBeenCalledWith(v.appointmentId, true))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Sent to the doctor for an estimate.')
    )
    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
  })

  it('shows the server’s sentence and reads the list again when the visit turns out to have an invoice', async () => {
    const user = userEvent.setup()
    const v = visit('Arrived Ama')
    const sentence =
      'This visit already has invoice INV-2026-00010, so it cannot go back to the doctor for an estimate.'
    vi.mocked(routeVisit).mockResolvedValue({
      success: false,
      error: sentence,
      code: 'VISIT_ALREADY_INVOICED',
      invoiceNumber: 'INV-2026-00010',
      httpStatus: 409,
    } as never)
    await renderLens([v])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(within(rowOf('Arrived Ama')).getByTitle(SEND))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
    expect(toast.success).not.toHaveBeenCalled()
    // The list on screen was out of date: it is read again, so the row shows what is true now.
    await waitFor(() =>
      expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBeGreaterThan(before)
    )
  })

  it('any other failure is shown too, and does not reload the list', async () => {
    const user = userEvent.setup()
    vi.mocked(routeVisit).mockResolvedValue({
      success: false,
      error: 'Failed to change routing',
    } as never)
    await renderLens([visit('Arrived Ama')])
    const before = vi.mocked(getReceptionWorklist).mock.calls.length

    await user.click(within(rowOf('Arrived Ama')).getByTitle(SEND))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to change routing'))
    expect(vi.mocked(getReceptionWorklist).mock.calls.length).toBe(before)
  })
})

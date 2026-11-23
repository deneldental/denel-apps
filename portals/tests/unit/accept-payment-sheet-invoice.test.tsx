/**
 * Task 8.1 — the Accept Payment sheet for a visit that already has an invoice (a walk-in).
 * See project-docs/production-walkthrough/register.md (P2-30).
 *
 * A walk-in is recorded with its own invoice, issued and linked to the visit. The sheet that collects
 * its payment used to offer "One-time payment" first, which raises a SECOND invoice for the same
 * services and leaves the walk-in's own open. So when the sheet is handed that invoice it offers
 * "Pay invoice INV-… (GH₵X due)" in its place, which is Receive Payment on that invoice, starting at
 * what is owed. "Payment plan" (and Insurance, while the clinic has it switched on) stay.
 *
 * The sheet and its card grid are real. The payment forms and the Receive Payment dialog are probes
 * that record what they are handed. Insurance is switched off at the clinic until it is used (Task
 * 8.11): the card follows `useInsuranceEnabled`, stubbed here as ON so the card can be chosen.
 */
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/** The props the stubbed payment sheets and dialogs are given, as the tests use them. */
type StubProps = {
  open?: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: (info?: { checkedIn?: boolean }) => void
  onPosted?: () => void
  [key: string]: unknown
}

const seen = vi.hoisted(() => ({
  oneTime: null as null | StubProps,
  plan: null as null | StubProps,
  insurance: null as null | StubProps,
  receive: null as null | StubProps,
}))

vi.mock('@/features/payments/components/one-time-payment-sheet', () => ({
  OneTimePaymentSheet: (props: StubProps) => {
    seen.oneTime = props
    return <div>one-time form</div>
  },
}))
vi.mock('@/features/payments/components/plan-payment-sheet', () => ({
  PlanPaymentSheet: (props: StubProps) => {
    seen.plan = props
    return <div>plan form</div>
  },
}))
vi.mock('@/shared/hooks/use-insurance-enabled', () => ({ useInsuranceEnabled: () => true }))
vi.mock('@/features/payments/components/insurance-claim-sheet', () => ({
  InsuranceClaimSheet: (props: StubProps) => {
    seen.insurance = props
    return <div>insurance form</div>
  },
}))
vi.mock('@/features/payments/components/receive-payment-dialog', () => ({
  ReceivePaymentDialog: (props: StubProps) => {
    seen.receive = props
    return (
      <div data-testid="receive-probe">
        <span>patient:{String(props.patientId)}</span>
        <span>invoice:{String(props.invoiceId)}</span>
        <span>amount:{String(props.initialAmount)}</span>
        <span>link:{String(props.linkAppointmentId)}</span>
        <span>appointment:{String(props.appointmentId)}</span>
        <button type="button" onClick={() => props.onPosted?.()}>
          probe: payment posted
        </button>
        <button type="button" onClick={() => props.onOpenChange(false)}>
          probe: close
        </button>
      </div>
    )
  },
}))

import { AcceptPaymentSheet } from '@/features/payments/components/accept-payment-sheet'
import { formatCurrency } from '@/shared/utils/currency'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)

afterEach(() => {
  seen.oneTime = seen.plan = seen.insurance = seen.receive = null
  vi.clearAllMocks()
})

/** The invoice a walk-in was recorded with: issued, nothing paid, 150.00 owed. */
const INVOICE = { id: 'inv-1', invoiceNumber: 'INV-2026-00007', balance: 15000 }

function mount(extra: Record<string, unknown> = {}) {
  const onSuccess = vi.fn()
  const onOpenChange = vi.fn()
  const props = {
    open: true,
    onOpenChange,
    onSuccess,
    presetPatientId: 'pat-1',
    linkAppointmentId: 'walk-1',
    ...extra,
  }
  const view = renderWithRouter(<AcceptPaymentSheet {...props} />)
  return {
    onSuccess,
    onOpenChange,
    /** The parent hands the sheet other props, as a refreshed day's list does. */
    rerenderWith: (more: Record<string, unknown>) =>
      view.rerender(<AcceptPaymentSheet {...props} {...more} />),
  }
}

describe('a visit that already has an invoice', () => {
  it('with an invoice the first card opens the Receive Payment stub with invoiceId and patientId; One-time is never rendered; Plan still is', async () => {
    mount({ invoice: INVOICE })

    // The cards: the invoice first, the plan still there, never a second invoice for the same services.
    expect(await screen.findByText('Pay invoice INV-2026-00007')).toBeInTheDocument()
    expect(screen.getByText(`${formatCurrency(15000)} due`)).toBeInTheDocument()
    expect(screen.getByText('Payment plan')).toBeInTheDocument()
    expect(screen.queryByText('One-time payment')).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Pay invoice INV-2026-00007'))

    const probe = await screen.findByTestId('receive-probe')
    expect(probe).toHaveTextContent('patient:pat-1')
    expect(probe).toHaveTextContent('invoice:inv-1')
    // It starts at what is owed, so paying the invoice in full is one click.
    expect(probe).toHaveTextContent('amount:15000')
    // The one-time form is never reached.
    expect(seen.oneTime).toBeNull()
  })

  it('names the walk-in’s visit on the payment, and is not a check-in (the receipt still shows)', async () => {
    mount({ invoice: INVOICE })
    fireEvent.click(await screen.findByText('Pay invoice INV-2026-00007'))

    const probe = await screen.findByTestId('receive-probe')
    expect(probe).toHaveTextContent('link:walk-1')
    expect(probe).toHaveTextContent('appointment:undefined')
  })

  it('reports the payment as a success, and goes back to the cards', async () => {
    const { onSuccess } = mount({ invoice: INVOICE })
    fireEvent.click(await screen.findByText('Pay invoice INV-2026-00007'))
    fireEvent.click(await screen.findByRole('button', { name: 'probe: payment posted' }))

    expect(onSuccess).toHaveBeenCalledTimes(1)
    // A payment on an invoice is not a check-in.
    expect(onSuccess.mock.calls[0][0]?.checkedIn).toBeFalsy()
    expect(await screen.findByText('Pay invoice INV-2026-00007')).toBeInTheDocument()
  })

  it('closing the Receive Payment dialog closes the whole flow, as it does for a plan payment', async () => {
    const { onOpenChange } = mount({ invoice: INVOICE })
    fireEvent.click(await screen.findByText('Pay invoice INV-2026-00007'))
    fireEvent.click(await screen.findByRole('button', { name: 'probe: close' }))

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('still offers a payment plan, and names the visit on it as before', async () => {
    mount({ invoice: INVOICE })
    fireEvent.click(await screen.findByText('Payment plan'))

    expect(await screen.findByText('plan form')).toBeInTheDocument()
    expect(seen.plan).toMatchObject({ appointmentId: 'walk-1', presetPatientId: 'pat-1' })
  })

  it('still offers Insurance while the clinic has it switched on', async () => {
    mount({ invoice: INVOICE })
    fireEvent.click(await screen.findByText('Insurance'))

    expect(await screen.findByText('insurance form')).toBeInTheDocument()
  })

  it('says what is due in the card, as the invoice reads now', async () => {
    mount({ invoice: { ...INVOICE, balance: 4000 } })

    expect(await screen.findByText(`${formatCurrency(4000)} due`)).toBeInTheDocument()
  })
})

// The "Pay invoice" card exists to keep a second invoice from being raised for services that already have
// one. If it is chosen and there is nothing to pay after all (no patient to pay for, or the invoice went
// away when the day's list refreshed), the sheet shows the cards again. It must never fall through to the
// One-time form, the very thing the card replaces.
describe('Pay invoice chosen with nothing to pay', () => {
  const CARDS_TEXT = 'Select the type of payment you want to accept.'

  it('shows the cards again when there is no patient to pay for, never the One-time form', async () => {
    mount({ invoice: INVOICE, presetPatientId: undefined })
    fireEvent.click(await screen.findByText('Pay invoice INV-2026-00007'))

    expect(await screen.findByText(CARDS_TEXT)).toBeInTheDocument()
    expect(screen.queryByText('one-time form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('receive-probe')).not.toBeInTheDocument()
    expect(seen.oneTime).toBeNull()
    expect(seen.receive).toBeNull()
  })

  it('shows the cards again when the invoice goes away after the card was chosen, never the One-time form', async () => {
    const { rerenderWith } = mount({ invoice: INVOICE })
    fireEvent.click(await screen.findByText('Pay invoice INV-2026-00007'))
    expect(await screen.findByTestId('receive-probe')).toBeInTheDocument()

    rerenderWith({ invoice: undefined })

    expect(await screen.findByText(CARDS_TEXT)).toBeInTheDocument()
    expect(screen.queryByTestId('receive-probe')).not.toBeInTheDocument()
    expect(screen.queryByText('one-time form')).not.toBeInTheDocument()
    expect(seen.oneTime).toBeNull()
  })
})

describe('a payment with no invoice behind it', () => {
  it('offers the One-time card and no Pay invoice card, as before', async () => {
    mount({ linkAppointmentId: undefined })

    expect(await screen.findByText('One-time payment')).toBeInTheDocument()
    expect(screen.getByText('Payment plan')).toBeInTheDocument()
    expect(screen.queryByText(/pay invoice/i)).not.toBeInTheDocument()
  })

  it('opens the one-time form from that card', async () => {
    mount({ linkAppointmentId: undefined })
    fireEvent.click(await screen.findByText('One-time payment'))

    expect(await screen.findByText('one-time form')).toBeInTheDocument()
    expect(seen.receive).toBeNull()
  })
})

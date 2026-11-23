/**
 * Task 8.11 (flow 2.19, P2-42) — what the shared payment-method dropdown lists.
 *
 * It is fed by the clinic's payment-method lookup, which holds Wallet credit and Insurance beside the
 * methods money moves by (migration 0213). Two things take rows out of it:
 *
 *  - the Insurance switch. Insurance is switched off at the clinic until it is used (Settings → Module
 *    Visibility), and while it is off, the method named `insurance` is not offered anywhere. It FAILS
 *    CLOSED: until the setting has been read, or when it could not be, the method is not listed. Wallet
 *    credit is not affected: Receive Payment and Confirm estimate use it.
 *
 *  - `purpose="cash_methods"`, for every screen where money LEAVES the clinic (an expense, a bill, a
 *    refund, a specialist's payout, a lab bill paid out of the till): only cash, card, mobile money
 *    and bank transfer can pay out, so Wallet credit and Insurance are never offered there, whatever the
 *    switch says. (The expense forms offered both: an expense "paid" by them posted as cash that never
 *    left the till.) The daily report's till balances count money RECEIVED, so they do not say so.
 *
 * The dropdown is real; only the two lookups it reads are stubbed.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => ({
  methods: [] as Array<{ id: string; name: string; displayName: string | null; isActive: boolean }>,
  insuranceOn: false,
}))
vi.mock('@/shared/hooks/use-payment-methods', () => ({
  usePaymentMethods: () => ({ methods: lookup.methods, isLoading: false, error: null }),
}))
vi.mock('@/shared/hooks/use-insurance-enabled', () => ({
  useInsuranceEnabled: vi.fn((_enabled?: boolean) => lookup.insuranceOn),
}))

import { PaymentMethodSelect } from '@/shared/components/payment-method-select'
import { useInsuranceEnabled } from '@/shared/hooks/use-insurance-enabled'
import { installRadixPolyfills } from './_service-lines-kit'

beforeAll(installRadixPolyfills)

const CASH = { id: 'm1', name: 'cash', displayName: 'Cash', isActive: true }
const CARD = { id: 'm2', name: 'card', displayName: 'Card', isActive: true }
const MOMO = { id: 'm3', name: 'momo', displayName: 'Mobile Money', isActive: true }
const BANK = { id: 'm4', name: 'bank_transfer', displayName: 'Bank Transfer', isActive: true }
const INSURANCE = { id: 'm5', name: 'insurance', displayName: 'Insurance', isActive: true }
const WALLET = { id: 'm6', name: 'wallet', displayName: 'Wallet credit', isActive: true }
const OLD_POS = { id: 'm7', name: 'hubtel_pos', displayName: 'Hubtel POS', isActive: false }

afterEach(() => {
  lookup.methods = []
  lookup.insuranceOn = false
  vi.clearAllMocks()
})

/** Open a dropdown and read the methods it lists, in order. */
async function optionsOf(ui: React.ReactElement): Promise<string[]> {
  const view = render(ui)
  fireEvent.click(screen.getByRole('combobox'))
  const options = (await screen.findAllByRole('option')).map((o) => o.textContent ?? '')
  view.unmount()
  return options
}

const select = (props: Partial<React.ComponentProps<typeof PaymentMethodSelect>> = {}) => (
  <PaymentMethodSelect value="" onValueChange={() => {}} {...props} />
)

describe('the Insurance switch', () => {
  it('insurance is dropped while off, shown when on, wallet unaffected', async () => {
    lookup.methods = [CASH, CARD, MOMO, INSURANCE, WALLET, OLD_POS]

    // Off: no Insurance, and Wallet credit is still there (Receive Payment uses it). An inactive row is
    // never listed, as before.
    lookup.insuranceOn = false
    expect(await optionsOf(select())).toEqual(['Cash', 'Card', 'Mobile Money', 'Wallet credit'])

    // On: the switch brings the method back, in its place in the list.
    lookup.insuranceOn = true
    expect(await optionsOf(select())).toEqual([
      'Cash',
      'Card',
      'Mobile Money',
      'Insurance',
      'Wallet credit',
    ])
  })

  it('finds the method by its name whatever the capitals, as an administrator may have typed it', async () => {
    lookup.methods = [CASH, { ...INSURANCE, name: 'Insurance' }]

    lookup.insuranceOn = false
    expect(await optionsOf(select())).toEqual(['Cash'])
    lookup.insuranceOn = true
    expect(await optionsOf(select())).toEqual(['Cash', 'Insurance'])
  })

  it('keeps `excludeMethods` working beside the switch (a wallet top-up cannot be funded from the wallet)', async () => {
    lookup.methods = [CASH, INSURANCE, WALLET]
    lookup.insuranceOn = true

    expect(await optionsOf(select({ excludeMethods: ['wallet'] }))).toEqual(['Cash', 'Insurance'])
  })
})

describe('purpose "cash_methods"', () => {
  it('purpose cash_methods never lists wallet or insurance', async () => {
    lookup.methods = [CASH, CARD, MOMO, BANK, INSURANCE, WALLET]

    // With the switch off, and with it ON: the screen is a pay-out either way.
    for (const insuranceOn of [false, true]) {
      lookup.insuranceOn = insuranceOn
      expect(
        await optionsOf(select({ purpose: 'cash_methods' })),
        `insurance on: ${insuranceOn}`
      ).toEqual(['Cash', 'Card', 'Mobile Money', 'Bank Transfer'])
    }
  })

  it('reads the names the way the server does: capitals, spaces and hyphens are ignored, and only the whole names go', async () => {
    lookup.methods = [
      CASH,
      { id: 'a', name: 'wallet_credit', displayName: 'Wallet credit (old)', isActive: true },
      { id: 'b', name: 'Wallet Credit', displayName: 'Wallet Credit (typed)', isActive: true },
      { id: 'c', name: 'Insurance', displayName: 'Insurance (typed)', isActive: true },
      { id: 'd', name: 'petty_wallet_cash', displayName: 'Petty wallet cash', isActive: true },
      // A hyphen, and capitals with a trailing space: the same names as `wallet_credit` and `insurance`.
      { id: 'e', name: 'wallet-credit', displayName: 'Wallet credit (hyphen)', isActive: true },
      { id: 'f', name: 'INSURANCE ', displayName: 'Insurance (capitals, space)', isActive: true },
    ]
    lookup.insuranceOn = true

    expect(await optionsOf(select({ purpose: 'cash_methods' }))).toEqual([
      'Cash',
      'Petty wallet cash',
    ])
  })

  it('does not ask whether Insurance is on: the list never has it, so it makes no request for the setting', () => {
    lookup.methods = [CASH, INSURANCE]
    render(select({ purpose: 'cash_methods' }))

    expect(useInsuranceEnabled).toHaveBeenCalledWith(false)

    // A picker with no purpose does ask.
    vi.mocked(useInsuranceEnabled).mockClear()
    render(select())
    expect(useInsuranceEnabled).toHaveBeenCalledWith(true)
  })

  it('still shows what a screen starts with: a value that is in the list stays selected', () => {
    lookup.methods = [CASH, CARD]
    render(select({ value: 'card', purpose: 'cash_methods' }))

    expect(screen.getByRole('combobox')).toHaveTextContent('Card')
  })
})

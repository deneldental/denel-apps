/**
 * P2-288 (the owner's decision of 2026-12-07): only an administrator confirms a petty-cash expense above the
 * limit. Petty Cash → Transactions offers Confirm on such a row to an administrator only; anyone else reads
 * "An administrator confirms" there. A row within the limit keeps Confirm for whoever may update expenses,
 * and Flag stays open to them (the owner decided about Confirm only).
 *
 * The limit comes from the box-balance read (the same figure the "Over limit" badge compares). While it is not
 * known, a non-administrator is offered no Confirm at all, and no sentence either (fail closed: the server
 * refuses above the limit, `routes/petty-cash.ts`). Confirm and Flag are drawn only for a role that may update
 * expenses, the permission both routes ask (before, a role that could only read was shown both).
 *
 * The tab is real and reads the permission payload through the app's own provider; only the network is stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/petty-cash', () => ({
  confirmPettyTransaction: vi.fn(),
  flagPettyTransaction: vi.fn(),
  getPettyBalance: vi.fn(),
  getPettyTransactions: vi.fn(),
  recordPettyReplenishment: vi.fn(),
}))
vi.mock('@/lib/actions/upload', () => ({ uploadExpenseFile: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { toast } from 'sonner'
import { PettyTransactionsTab } from '@/features/petty-cash/components/petty-transactions-tab'
import {
  confirmPettyTransaction,
  getPettyBalance,
  getPettyTransactions,
} from '@/lib/actions/petty-cash'
import { type PermissionsPayload, PermissionsProvider } from '@/lib/permissions-context'
import { renderWithRouter } from './_test-utils'

const ADMINISTRATOR_CONFIRMS = 'An administrator confirms'
const LIMIT = 50_000 // GHS 500, in pesewas

const txn = (
  id: string,
  recipient: string,
  amount: number,
  confirmationStatus: 'pending' | 'confirmed' | 'flagged'
) => ({
  id,
  date: '2026-12-02T10:00:00.000Z',
  category: 'communications',
  categoryDisplay: 'Communications (SMS / Email)',
  pettyRefType: 'service_provider',
  amount,
  paidTo: recipient,
  pettyRefName: recipient,
  pettyRefContact: null,
  attachmentUrl: null,
  paymentMethod: 'cash',
  description: null,
  confirmationStatus,
  confirmationNote: confirmationStatus === 'flagged' ? 'Receipt missing' : null,
  confirmationProofUrl: null,
  confirmedAt: null,
  submittedBy: 'Sarah Sackuah',
  confirmedBy: null,
})

const ROWS = [
  txn('t-over', 'Over the limit, pending', 69_000, 'pending'),
  txn('t-within', 'Within the limit, pending', 30_000, 'pending'),
  txn('t-at', 'At the limit, pending', LIMIT, 'pending'),
  txn('t-done', 'Already confirmed', 500, 'confirmed'),
  txn('t-flagged', 'Over the limit, flagged', 90_000, 'flagged'),
]

const BALANCE = {
  source: 'default',
  floatAmount: 500_000,
  since: '2026-12-01T00:00:00.000Z',
  spentSince: 0,
  balance: 500_000,
  warningThreshold: 100_000,
  belowWarning: false,
  approvalLimit: LIMIT,
  maxActiveIousPerStaff: 3,
  lastReplenishment: null,
}

beforeEach(() => {
  vi.mocked(getPettyTransactions).mockResolvedValue({
    success: true,
    data: { transactions: ROWS, totals: { count: ROWS.length, amount: 0, byStatus: {} } },
  } as never)
  vi.mocked(getPettyBalance).mockResolvedValue({ success: true, data: BALANCE } as never)
})
afterEach(() => vi.resetAllMocks())

const FRONT_DESK = { expenses: ['read', 'create', 'update'] }

function openTabAs(permissions: Record<string, string[]>, isAdmin = false) {
  const payload: PermissionsPayload = {
    isAdmin,
    roleId: isAdmin ? 'admin' : 'receptionist',
    scopes: ['portal'],
    accessibleModules: Object.keys(permissions),
    permissions,
  }
  renderWithRouter(
    <PermissionsProvider value={payload}>
      <PettyTransactionsTab />
    </PermissionsProvider>
  )
}

/** The row of one recipient, once the list and the limit have both been read. */
async function row(recipient: string) {
  const cell = await screen.findByText(recipient)
  const tr = cell.closest('tr')
  if (!tr) throw new Error(`no row for ${recipient}`)
  return within(tr as HTMLElement)
}

async function limitIsKnown() {
  // The "Over limit" badge is drawn once the box balance (and its limit) has been read.
  await waitFor(() => expect(screen.getAllByText('Over limit').length).toBeGreaterThan(0))
}

describe('Petty Cash → Transactions: Confirm above the limit (P2-288)', () => {
  it('tells the front desk an administrator confirms a pending expense above the limit, with no Confirm', async () => {
    openTabAs(FRONT_DESK)
    await limitIsKnown()

    const over = await row('Over the limit, pending')
    expect(over.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument()
    expect(over.getByText(ADMINISTRATOR_CONFIRMS)).toBeInTheDocument()
    expect(over.getByRole('button', { name: /flag/i })).toBeInTheDocument()
  })

  it('treats a flagged expense above the limit the same way', async () => {
    openTabAs(FRONT_DESK)
    await limitIsKnown()

    const flagged = await row('Over the limit, flagged')
    expect(flagged.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument()
    expect(flagged.getByText(ADMINISTRATOR_CONFIRMS)).toBeInTheDocument()
  })

  it('keeps Confirm for the front desk within the limit, the limit itself included', async () => {
    openTabAs(FRONT_DESK)
    await limitIsKnown()

    for (const recipient of ['Within the limit, pending', 'At the limit, pending']) {
      const r = await row(recipient)
      expect(r.getByRole('button', { name: /confirm/i })).toBeInTheDocument()
      expect(r.queryByText(ADMINISTRATOR_CONFIRMS)).not.toBeInTheDocument()
    }
  })

  it('offers an administrator Confirm on every expense that is not confirmed yet', async () => {
    openTabAs({}, true)
    await limitIsKnown()

    for (const recipient of [
      'Over the limit, pending',
      'Over the limit, flagged',
      'Within the limit, pending',
    ]) {
      const r = await row(recipient)
      expect(r.getByRole('button', { name: /confirm/i })).toBeInTheDocument()
    }
    expect(screen.queryByText(ADMINISTRATOR_CONFIRMS)).not.toBeInTheDocument()
  })

  it('offers no Confirm to the front desk while the limit is unknown, and says nothing in its place', async () => {
    vi.mocked(getPettyBalance).mockResolvedValue({ success: false, error: 'Failed' } as never)
    openTabAs(FRONT_DESK)

    for (const recipient of ['Over the limit, pending', 'Within the limit, pending']) {
      const r = await row(recipient)
      expect(r.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument()
      expect(r.getByRole('button', { name: /flag/i })).toBeInTheDocument()
    }
    expect(screen.queryByText(ADMINISTRATOR_CONFIRMS)).not.toBeInTheDocument()
  })

  it('draws neither Confirm nor Flag for a role that can only read expenses', async () => {
    openTabAs({ expenses: ['read'] })
    await limitIsKnown()

    await screen.findByText('Within the limit, pending')
    expect(screen.queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /flag/i })).not.toBeInTheDocument()
    expect(screen.queryByText(ADMINISTRATOR_CONFIRMS)).not.toBeInTheDocument()
  })

  it("shows the server's sentence when a Confirm is refused", async () => {
    const sentence = 'Only an administrator can confirm an expense above the petty-cash limit.'
    vi.mocked(confirmPettyTransaction).mockResolvedValue({
      success: false,
      error: sentence,
    } as never)
    openTabAs(FRONT_DESK)
    await limitIsKnown()

    const withinLimit = await row('Within the limit, pending')
    fireEvent.click(withinLimit.getByRole('button', { name: /confirm/i }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Confirm'
      ) as HTMLElement
    )

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(sentence))
  })
})

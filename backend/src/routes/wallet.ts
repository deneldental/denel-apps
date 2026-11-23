import { desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { getDb } from '../db'
import { walletTransactions } from '../db/schema'
import {
  autoSettleInvoices,
  creditWallet,
  getOrCreateWallet,
  writeTimeline,
} from '../lib/ledger-service'
import { ACTIONS, MODULES } from '../lib/modules'
import { MAX_PAYMENT_AMOUNT } from '../lib/payment-sources'
import { checkPermission, getCurrentUser, isAdminUser } from '../lib/rbac'
import type { HonoEnv } from '../lib/types'

const walletApp = new Hono<HonoEnv>()

/** What the manual credit door answers anyone but an Administrator (403 `ADMINISTRATOR_ONLY`). */
const CREDIT_ADMINISTRATOR_ONLY =
  'Only an Administrator can add credit to a patient wallet by hand.'

/** The one sentence for an amount the door will not take. */
const CREDIT_AMOUNT_SENTENCE = `amount must be a whole number of pesewas, at least 1 and at most ${MAX_PAYMENT_AMOUNT} (GHS 21,474,836.47)`

// GET /api/wallet/patient/:patientId — wallet summary + transaction history
walletApp.get('/patient/:patientId', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.PAYMENTS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { patientId } = c.req.param()
  const db = getDb(process.env.DATABASE_URL!)

  const wallet = await getOrCreateWallet(db, patientId)

  const transactions = await db.query.walletTransactions.findMany({
    where: eq(walletTransactions.patientId, patientId),
    orderBy: [desc(walletTransactions.createdAt)],
  })

  return c.json({ success: true, data: { wallet, transactions } })
})

// POST /api/wallet/patient/:patientId/credit — manually add credit (adjustment)
//
// An Administrator's correction, and nobody else's (final review R1 F3). It writes the wallet's rows
// ONLY: no journal entry, no payment, no cash. GL 2200 therefore differs from the sum of the wallets by
// whatever this door adds. `POST /api/payments/refund` pays cash out of the wallet (all of it but the credit
// an unpaid insurance claim put there, `lib/refundable-credit.ts`), and any holder of `payments:create` may
// call that, so a caller who could add credit here could mint it and refund it. No screen of any app calls
// this door.
walletApp.post('/patient/:patientId/credit', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.PAYMENTS as string, ACTIONS.CREATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)
  if (!isAdminUser(user)) {
    return c.json({ error: CREDIT_ADMINISTRATOR_ONLY, code: 'ADMINISTRATOR_ONLY' }, 403)
  }

  const { patientId } = c.req.param()
  const db = getDb(process.env.DATABASE_URL!)
  const body = (await c.req.json().catch(() => null)) as {
    amount?: unknown
    description?: unknown
  } | null

  // Whole pesewas, 1 up to what a payment can hold (the 32-bit column): a fraction, text, zero, a
  // negative or a larger figure never reaches the wallet.
  const amount = body?.amount
  if (
    typeof amount !== 'number' ||
    !Number.isInteger(amount) ||
    amount < 1 ||
    amount > MAX_PAYMENT_AMOUNT
  ) {
    return c.json({ error: CREDIT_AMOUNT_SENTENCE }, 400)
  }
  const description =
    typeof body?.description === 'string' && body.description.trim()
      ? body.description.trim()
      : 'Manual credit adjustment'

  const { wallet, transaction } = await creditWallet(
    db,
    patientId,
    amount,
    'adjustment',
    null,
    description,
    user.id
  )

  await writeTimeline(
    db,
    patientId,
    'wallet_credit',
    `Wallet credited — GHS ${(amount / 100).toFixed(2)}`,
    {
      referenceType: 'wallet_transaction',
      referenceId: transaction.id,
      amount,
      createdById: user.id,
    }
  )

  return c.json({ success: true, data: { wallet, transaction } })
})

// POST /api/wallet/patient/:patientId/allocate — allocate unallocated credit to an invoice
walletApp.post('/patient/:patientId/allocate', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.PAYMENTS as string, ACTIONS.UPDATE as string)))
    return c.json({ error: 'Unauthorized' }, 403)

  const { patientId } = c.req.param()
  const db = getDb(process.env.DATABASE_URL!)
  const body = await c.req.json() // { invoiceId, amount }

  if (!body.invoiceId) return c.json({ error: 'invoiceId required' }, 400)
  if (!body.amount || body.amount <= 0) return c.json({ error: 'amount must be positive' }, 400)

  const wallet = await getOrCreateWallet(db, patientId)
  if (wallet.creditBalance < body.amount) {
    return c.json(
      {
        error: `Insufficient wallet balance. Available: GHS ${(wallet.creditBalance / 100).toFixed(2)}`,
      },
      400
    )
  }

  const settled = await autoSettleInvoices(db, patientId, null, body.amount, user.id)

  return c.json({ success: true, data: { settled } })
})

export { walletApp }

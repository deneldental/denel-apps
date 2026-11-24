/**
 * Two requests for ONE invoice at the same moment, made deterministic (a test helper, not a test).
 *
 * Two requests that start together may or may not overlap, depending on how quickly each gets a connection, so
 * a test of a double click cannot rely on them doing so. `holdInvoiceRow` takes the invoice's row lock from a
 * connection of its own; `twoAtOnce` sends the requests while it is held and lets it go only once TWO sessions
 * are provably waiting on a lock (`waitForBlockedSessions`), never after a guessed delay. Whatever the routes
 * do first, they cannot get past the row (or the lock one of them takes after it), so both are in flight when
 * the gate opens, and what they then do to each other is up to the code under test.
 *
 * The gate is released on every path, including a timeout, and the requests are settled before an error is
 * rethrown, so nothing is left waiting or rejecting unobserved.
 */
import { sql } from 'drizzle-orm'
import type { DB } from '../../src/db'
import { waitForBlockedSessions } from './_fixtures'

/** Hold a row lock on the invoice from a connection of its own; returns the function that lets it go. */
export async function holdInvoiceRow(db: DB, invoiceId: string): Promise<() => Promise<void>> {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  let held!: () => void
  const isHeld = new Promise<void>((resolve) => {
    held = resolve
  })
  const holder = db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM invoices WHERE id = ${invoiceId} FOR UPDATE`)
    held()
    await opened
  })
  holder.catch(() => held())
  await isHeld
  return async () => {
    open()
    await holder
  }
}

/**
 * Send two requests (`send` is called twice) while the invoice's row is held from outside, and let them go only
 * once both are provably waiting on a lock. Returns what they answered, in the order they were sent.
 */
export async function twoAtOnce<T extends { status: number }>(
  db: DB,
  invoiceId: string,
  send: () => Promise<T>
): Promise<T[]> {
  const release = await holdInvoiceRow(db, invoiceId)
  let requests: Array<Promise<T>> = []
  try {
    requests = [send(), send()]
    await waitForBlockedSessions(2)
  } catch (error) {
    await release()
    await Promise.allSettled(requests)
    throw error
  }
  await release()
  return Promise.all(requests)
}

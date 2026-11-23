/**
 * Task 8.18, fix round 1 (review Important 4) — `postRefund` reads the held-back claim credit AFTER it has
 * locked the patient's wallet row, and BEFORE its first write, through the refund's own transaction.
 *
 * Why the order matters. A claim recorded at the same moment (`POST /api/insurance/reconciliation`) updates
 * `patient_wallets` in its own transaction and holds that row's lock until it commits. A refund that read the claim credit
 * BEFORE taking the lock could read before the claim committed and then pay out against credit the claim
 * has just added. The lock is what makes the two take turns, so the read has to come after it, inside the
 * same transaction (a read through the pool would not be serialised by the lock at all), and before the
 * refund writes anything (`nextNumber`, the payment row, the journal entry, the wallet debit): a refusal
 * after a write would leave the sequence advanced or rely on the rollback.
 *
 * Nothing but the reading order proves it (the two-connection race is not reproducible here), so this guard
 * reads the source of `postRefund` with the TypeScript parser: calls, not text, so a comment or a string that
 * names `claimCreditHeldBack(` counts for nothing. It has a self-test on made-up sources (reversed order, a
 * missing call, a write first, a read through the pool) so it cannot go blind.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC } from './_source-scan'

const PAYMENT_SERVICE = join(BACKEND_SRC, 'lib', 'payment-service.ts')

/** What the refund writes: a plain call to one of these, or a `.insert(` / `.update(` / `.delete(` on a handle. */
const WRITE_FUNCTIONS = new Set([
  'nextNumber',
  'postJournalEntry',
  'debitWallet',
  'creditWallet',
  'writeTimeline',
])
const WRITE_METHODS = new Set(['insert', 'update', 'delete'])

type Call = {
  node: ts.CallExpression
  name: string
  /** A method call (`tx.insert(...)`), not a plain function call. */
  method: boolean
  at: number
  firstArg: string | null
}

/** Every call under `root`, with the name it is made by (a function's, or a method's), in source order. */
function callsUnder(root: ts.Node, source: ts.SourceFile): Call[] {
  const calls: Call[] = []
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const method = ts.isPropertyAccessExpression(callee)
      const name = ts.isIdentifier(callee) ? callee.text : method ? callee.name.text : null
      if (name !== null) {
        calls.push({
          node,
          name,
          method,
          at: node.getStart(source),
          firstArg: node.arguments[0]?.getText(source) ?? null,
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return calls
}

/**
 * What is wrong with the order in which `functionName` (in `text`) locks the wallet, reads the held-back
 * claim credit and writes. An empty list is the order the rule wants.
 */
function lockOrderProblems(text: string, functionName = 'postRefund'): string[] {
  const source = ts.createSourceFile(
    'guard.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  const fn = source.statements.find(
    (s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === functionName
  )
  if (!fn?.body) return [`${functionName} was not found`]

  // Everything below must happen inside `db.transaction(async (tx) => { ... })`.
  const transaction = callsUnder(fn.body, source).find((c) => c.method && c.name === 'transaction')
  const callback = transaction?.node.arguments[0]
  if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
    return [`${functionName} no longer does its work inside db.transaction(async (tx) => { ... })`]
  }
  const handle = callback.parameters[0]?.name.getText(source)
  const calls = callsUnder(callback.body, source)

  const lock = calls.find((c) => !c.method && c.name === 'lockPatientWallet')
  const read = calls.find((c) => !c.method && c.name === 'claimCreditHeldBack')
  const writes = calls
    .filter((c) => (c.method ? WRITE_METHODS : WRITE_FUNCTIONS).has(c.name))
    .sort((a, b) => a.at - b.at)

  const problems: string[] = []
  if (!lock) problems.push('lockPatientWallet( is not called inside the transaction')
  if (!read) problems.push('claimCreditHeldBack( is not called inside the transaction')
  if (writes.length === 0) {
    problems.push('no write was found in the transaction (the guard cannot see the refund write)')
  }
  if (lock && read && read.at < lock.at) {
    problems.push(
      'claimCreditHeldBack( comes before lockPatientWallet(: it must be read under the lock'
    )
  }
  if (read && writes[0] && writes[0].at < read.at) {
    problems.push(
      `${writes[0].method ? '.' : ''}${writes[0].name}( writes before claimCreditHeldBack( has read`
    )
  }
  // The lock and the read go through the transaction's own handle, never the pool.
  for (const call of [lock, read]) {
    if (call && call.firstArg !== handle) {
      problems.push(`${call.name}( is given ${call.firstArg}, not the transaction handle ${handle}`)
    }
  }
  return problems
}

// ── Made-up sources for the self-test ─────────────────────────────────────────

/** A `postRefund` with the lines of `body` inside its transaction. */
const refundWith = (...body: string[]) =>
  [
    'export async function postRefund(db, input, userId) {',
    '  return db.transaction(async (tx) => {',
    ...body.map((line) => `    ${line}`),
    '  })',
    '}',
  ].join('\n')

const GET_OR_CREATE = 'await getOrCreateWallet(tx, input.patientId)'
const LOCK = 'const wallet = await lockPatientWallet(tx, input.patientId)'
const READ = 'const claimCredit = await claimCreditHeldBack(tx, input.patientId)'
const WRITE_LINES = [
  "const paymentNumber = await nextNumber(tx, 'payment', new Date())",
  'const [payment] = await tx.insert(payments).values({}).returning()',
  'const entry = await postJournalEntry(tx, {})',
  "await debitWallet(tx, input.patientId, 1, 'refund', payment.id, 'x', userId)",
]

/** The order the rule wants: make sure the wallet exists, lock it, read the claim credit, then write. */
const GOOD = refundWith(GET_OR_CREATE, LOCK, READ, ...WRITE_LINES)

describe('postRefund reads the held-back claim credit under the wallet lock, before it writes', () => {
  it('the real postRefund has the order the rule wants', () => {
    expect(lockOrderProblems(readFileSync(PAYMENT_SERVICE, 'utf8'))).toEqual([])
  })

  // The two breakages the rule is about, made on the REAL source in memory (nothing on disk changes). The
  // anchors are the two real lines: if either is renamed, this test says so and is updated with it.
  const REAL_READ =
    /^[ \t]*const claimCredit = await claimCreditHeldBack\(tx, input\.patientId\)\r?\n/m
  const REAL_LOCK = /^[ \t]*const wallet = await lockPatientWallet\(tx, input\.patientId\)\r?\n/m

  it('fails on the real source when its read line is moved above the lock', () => {
    const real = readFileSync(PAYMENT_SERVICE, 'utf8')
    expect(real).toMatch(REAL_READ)
    expect(real).toMatch(REAL_LOCK)

    const moved = real
      .replace(REAL_READ, '')
      .replace(
        REAL_LOCK,
        (lock) => `    const claimCredit = await claimCreditHeldBack(tx, input.patientId)\n${lock}`
      )

    expect(lockOrderProblems(moved)).toEqual([
      'claimCreditHeldBack( comes before lockPatientWallet(: it must be read under the lock',
    ])
  })

  it('fails on the real source when its read goes through the pool instead of the transaction', () => {
    const real = readFileSync(PAYMENT_SERVICE, 'utf8')
    expect(real).toMatch(REAL_READ)

    const viaPool = real.replace(
      'claimCreditHeldBack(tx, input.patientId)',
      'claimCreditHeldBack(db, input.patientId)'
    )

    expect(lockOrderProblems(viaPool)).toEqual([
      'claimCreditHeldBack( is given db, not the transaction handle tx',
    ])
  })

  // ── The guard cannot go blind ──────────────────────────────────────────────

  it('accepts the made-up source that has the order (so a failure below is the order, not the harness)', () => {
    expect(lockOrderProblems(GOOD)).toEqual([])
  })

  it('creating the wallet row before the lock is not a write that must wait for the read', () => {
    // `getOrCreateWallet` makes sure the row exists so that it can be locked: it comes first, by design.
    expect(lockOrderProblems(refundWith(GET_OR_CREATE, LOCK, READ, WRITE_LINES[0]))).toEqual([])
  })

  it('fails when the claim credit is read BEFORE the lock', () => {
    const problems = lockOrderProblems(refundWith(GET_OR_CREATE, READ, LOCK, ...WRITE_LINES))

    expect(problems).toEqual([
      'claimCreditHeldBack( comes before lockPatientWallet(: it must be read under the lock',
    ])
  })

  it('fails when the claim credit is never read', () => {
    const problems = lockOrderProblems(refundWith(GET_OR_CREATE, LOCK, ...WRITE_LINES))

    expect(problems).toContain('claimCreditHeldBack( is not called inside the transaction')
  })

  it('fails when the wallet is never locked', () => {
    const problems = lockOrderProblems(refundWith(GET_OR_CREATE, READ, ...WRITE_LINES))

    expect(problems).toContain('lockPatientWallet( is not called inside the transaction')
  })

  it.each(WRITE_LINES)('fails when a write comes first: %s', (write) => {
    const problems = lockOrderProblems(refundWith(GET_OR_CREATE, LOCK, write, READ))

    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/writes before claimCreditHeldBack\( has read$/)
  })

  it('fails when the claim credit is read through the pool instead of the transaction', () => {
    const problems = lockOrderProblems(
      refundWith(
        GET_OR_CREATE,
        LOCK,
        'const claimCredit = await claimCreditHeldBack(db, input.patientId)',
        ...WRITE_LINES
      )
    )

    expect(problems).toEqual(['claimCreditHeldBack( is given db, not the transaction handle tx'])
  })

  it('fails when the wallet is locked through the pool instead of the transaction', () => {
    const problems = lockOrderProblems(
      refundWith(
        GET_OR_CREATE,
        'const wallet = await lockPatientWallet(db, input.patientId)',
        READ,
        ...WRITE_LINES
      )
    )

    expect(problems).toEqual(['lockPatientWallet( is given db, not the transaction handle tx'])
  })

  it('fails when the work is no longer inside db.transaction', () => {
    const outside = [
      'export async function postRefund(db, input, userId) {',
      `  ${LOCK.replace('tx', 'db')}`,
      `  ${READ.replace('tx', 'db')}`,
      '}',
    ].join('\n')

    expect(lockOrderProblems(outside)).toEqual([
      'postRefund no longer does its work inside db.transaction(async (tx) => { ... })',
    ])
  })

  it('fails when postRefund is not there at all', () => {
    expect(lockOrderProblems('export async function somethingElse() {}')).toEqual([
      'postRefund was not found',
    ])
  })

  it('fails when it can see no write at all (it would have nothing to be ordered against)', () => {
    const problems = lockOrderProblems(refundWith(GET_OR_CREATE, LOCK, READ))

    expect(problems).toEqual([
      'no write was found in the transaction (the guard cannot see the refund write)',
    ])
  })

  // ── Calls, not words ───────────────────────────────────────────────────────

  it('a comment that names the call counts for nothing', () => {
    // A commented-out read above the lock does not put the real read before the lock ...
    const commentedAbove = refundWith(
      '// const claimCredit = await claimCreditHeldBack(tx, input.patientId)',
      GET_OR_CREATE,
      LOCK,
      READ,
      ...WRITE_LINES
    )
    expect(lockOrderProblems(commentedAbove)).toEqual([])

    // ... and a read that exists only in a comment is no read.
    const onlyCommented = refundWith(GET_OR_CREATE, LOCK, `/* ${READ} */`, ...WRITE_LINES)
    expect(lockOrderProblems(onlyCommented)).toContain(
      'claimCreditHeldBack( is not called inside the transaction'
    )
  })

  it('a string that names a write counts for nothing', () => {
    const wordsOnly = refundWith(
      GET_OR_CREATE,
      LOCK,
      "const note = 'nextNumber( and tx.insert( are only words here'",
      READ,
      ...WRITE_LINES
    )

    expect(lockOrderProblems(wordsOnly)).toEqual([])
  })
})

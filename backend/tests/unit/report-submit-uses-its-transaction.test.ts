/**
 * Task 8.21-D1, fix round 1 (review I-2) - every statement of the daily report's submit goes through the
 * submit's OWN transaction.
 *
 * The route is `db.transaction(async (rawTx) => { const tx = rawTx ...; ... })`. A statement, or a helper
 * (`loadDailyPayments`, `expenseTotalOn`, `recalculateReportTotals`, the books, the digest), handed the OUTER
 * `db` instead of `tx` runs on another connection: a journal entry it writes survives a later refusal (the
 * books then hold a sale the report does not), a recalculation updates a row it cannot see, a frozen digest
 * misses the submit's own sales. Nothing else could see it: the integration tests run the route inside a
 * sandbox transaction, where one connection serves both handles and a savepoint rollback undoes either.
 *
 * So the rule is read from the source, with the TypeScript parser (never a pattern): inside the callback of a
 * `db.transaction(...)` of `routes/reports.ts`, and inside every helper there whose first parameter is `tx`,
 * the identifier `db` must not appear at all. Comments, strings and property names (`x.db`) are not
 * identifiers and do not count. The behaviour is pinned by the spies of `routes/reports-create-handles.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC } from './_source-scan'

interface Mention {
  /** Where the identifier stands: the transaction callback, or the helper whose first parameter is `tx`. */
  where: string
  line: number
  text: string
}

/** True when `id` only names a property (`x.db`, `{ db: 1 }`, `{ db: DB }`), not a variable. */
function namesAProperty(id: ts.Identifier): boolean {
  const parent = id.parent
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === id) ||
    (ts.isPropertyAssignment(parent) && parent.name === id) ||
    (ts.isPropertySignature(parent) && parent.name === id) ||
    (ts.isQualifiedName(parent) && parent.right === id)
  )
}

/** What the scan found in `source`: how many transaction callbacks and `tx` helpers it read, and every mention of `db` in them. */
function scanForOuterHandle(source: string) {
  const file = ts.createSourceFile(
    'route.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  )
  const mentions: Mention[] = []
  let transactions = 0
  const helpers: string[] = []

  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1

  const readBody = (body: ts.Node, where: string) => {
    const walk = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node.text === 'db' && !namesAProperty(node)) {
        mentions.push({ where, line: lineOf(node), text: node.parent.getText(file).slice(0, 90) })
      }
      ts.forEachChild(node, walk)
    }
    walk(body)
  }

  const visit = (node: ts.Node) => {
    // db.transaction(async (rawTx) => { ... }): the callback's body.
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'transaction' &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'db'
    ) {
      const callback = node.arguments[0]
      if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
        transactions += 1
        readBody(callback.body, `the db.transaction callback at line ${lineOf(callback)}`)
      }
    }
    // function name(tx, ...) { ... }: a helper that is handed the transaction.
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node)) &&
      node.body &&
      node.parameters.length > 0 &&
      ts.isIdentifier(node.parameters[0].name) &&
      node.parameters[0].name.text === 'tx'
    ) {
      const name =
        (ts.isFunctionDeclaration(node) && node.name?.text) ||
        (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)
          ? node.parent.name.text
          : `the function at line ${lineOf(node)}`)
      helpers.push(name)
      readBody(node.body, `${name}(tx, ...)`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return { transactions, helpers, mentions }
}

describe('the daily report submit uses its own transaction, and nothing else (Task 8.21-D1, review I-2)', () => {
  const route = readFileSync(join(BACKEND_SRC, 'routes/reports.ts'), 'utf8')

  it('finds the submit`s transaction and the helpers that are handed it (a rename that hides them fails here, not silently)', () => {
    const { transactions, helpers } = scanForOuterHandle(route)

    expect(transactions).toBe(1)
    expect(helpers).toEqual(expect.arrayContaining(['restockTarget', 'putOnTheBooks']))
  })

  it('never mentions the outer `db` inside the transaction callback or a helper that takes `tx`', () => {
    const { mentions } = scanForOuterHandle(route)

    expect(mentions).toEqual([])
  })

  describe('the scan itself', () => {
    it('finds the outer handle handed to a helper inside the callback', () => {
      const { mentions } = scanForOuterHandle(`
        reportsApp.post('/', async (c) => {
          const created = await db.transaction(async (rawTx) => {
            const tx = rawTx
            const received = await loadDailyPayments(db, day, { withRows: false })
            return received
          })
        })`)

      expect(mentions).toHaveLength(1)
      expect(mentions[0].text).toContain('loadDailyPayments(db')
    })

    it('finds a statement on the pool and a mention inside a closure of the callback', () => {
      const { mentions } = scanForOuterHandle(`
        await db.transaction(async (rawTx) => {
          await db.update(items).set({ stockQuantity: 1 })
          const later = () => db.select().from(items)
          return later
        })`)

      expect(mentions).toHaveLength(2)
    })

    it('finds the outer handle in a helper whose first parameter is tx', () => {
      const { helpers, mentions } = scanForOuterHandle(`
        async function putOnTheBooks(tx, sale) {
          return postRetailSaleToGL(db, sale)
        }
        const noteIt = async (tx) => db.insert(notes)`)

      expect(helpers).toEqual(['putOnTheBooks', 'noteIt'])
      expect(mentions.map((m) => m.where)).toEqual(['putOnTheBooks(tx, ...)', 'noteIt(tx, ...)'])
    })

    it('does not count a comment, a string, a template text or a property named db', () => {
      const { transactions, mentions } = scanForOuterHandle(`
        await db.transaction(async (rawTx) => {
          // db is the pool: not here
          /* db again */
          const text = 'db' + \`the db\`
          const other = { db: 1 }
          return rawTx.db + other.db + text
        })`)

      expect(transactions).toBe(1)
      expect(mentions).toEqual([])
    })

    it('reads a transaction callback written as a function expression too, and ignores code outside every callback and helper', () => {
      const { transactions, mentions } = scanForOuterHandle(`
        const pool = db
        await db.transaction(async function (rawTx) {
          return db.select()
        })
        const outside = () => db.select()`)

      expect(transactions).toBe(1)
      expect(mentions).toHaveLength(1)
    })
  })
})

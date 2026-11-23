/**
 * Task 8.5 (P2-35) — "money received" is defined once, in `lib/received-payments.ts`, and the screens
 * that total it take it from there. This keeps the habit from coming back: it reads the readers'
 * source (comments out) and fails, naming the file and line, when one of them
 *
 *   - no longer builds its WHERE from `receivedOn` / `receivedBetween` / `loadDailyPayments`, or
 *   - writes its own "incoming and posted" filter (the definition that used to be copied, and that
 *     counted refunds, reversed rows and payments made from credit as receipts).
 *
 * Left alone on purpose, each a different measure or not a report of money received (the re-check
 * reads them): `routes/financial-analytics.ts` and `routes/clinic-ledger.ts` (the brief says so), the
 * lifetime-value query of the patient page in `routes/analytics.ts` (what a patient has paid in all),
 * `lib/lab-summary.ts` (lab revenue, allocated to lab invoices), `routes/patient-portal.ts` (the
 * patient's own history), `lib/payment-confirmation-sms.ts` (the amount of one payment event) and the
 * head count of patients touched in `lib/period-report-service.ts` (allow-listed below).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, withoutComments } from './_source-scan'

/** The definition itself, or the helper that states a window of instants as its days. */
const USES_DEFINITION = /received(?:On|Between)\(/

interface Reader {
  file: string
  /** What the reader is built from. */
  uses: RegExp
  /** Only this part of the file is the reader (from the first marker to the second). */
  region?: [from: string, to: string]
  /** Lines that may still read a payment's status or direction, and why. */
  kept?: Array<[line: RegExp, why: string]>
}

const READERS: Reader[] = [
  { file: 'lib/digest.ts', uses: /receivedOn\(/ },
  {
    file: 'lib/period-report-service.ts',
    uses: /receivedOn\(/,
    kept: [
      [
        /payments\.direction\} = 'incoming'/,
        'patients touched in a bucket (an appointment or any posted incoming payment): a head count, not an amount',
      ],
      [/payments\.status\} = 'posted'/, 'the same head count'],
    ],
  },
  { file: 'routes/dashboard.ts', uses: /receivedOn\(/ },
  {
    file: 'routes/analytics.ts',
    uses: USES_DEFINITION,
    // The quarterly breakdown and the Executive Overview, the first two routes of the file. The
    // lifetime-value query of the patient page below them is a different measure and stays as it is.
    region: ["analyticsApp.get('/', async", '// ─── GET /operational/appointments'],
  },
  { file: 'routes/analytics-insurance.ts', uses: USES_DEFINITION },
  { file: 'routes/analytics-store.ts', uses: USES_DEFINITION },
  { file: 'routes/financials.ts', uses: /receivedOn\(/ },
  { file: 'routes/reports.ts', uses: /loadDailyPayments\(/ },
]

/** A hand-written "money received" filter: the posted status or the incoming direction of a payment. */
const OWN_FILTER = /payments\.(?:status|direction)\b/

/** The part of the reader's source that this test reads, comments out. */
function readerCode(reader: Reader): string {
  const text = readFileSync(join(BACKEND_SRC, reader.file), 'utf8')
  if (!reader.region) return text
  const from = text.indexOf(reader.region[0])
  const to = text.indexOf(reader.region[1], from + 1)
  if (from < 0 || to < 0) throw new Error(`${reader.file}: the region markers moved`)
  return text.slice(from, to)
}

describe('money received has one definition', () => {
  it('the scan can see a hand-written filter', () => {
    expect(OWN_FILTER.test("eq(payments.status, 'posted')")).toBe(true)
    expect(OWN_FILTER.test("eq(payments.direction, 'incoming')")).toBe(true)
    expect(OWN_FILTER.test(['sql`$', '{payments.status} = 1`'].join(''))).toBe(true)
    expect(OWN_FILTER.test('eq(payments.patientId, id)')).toBe(false)
    expect(OWN_FILTER.test('payments.reversedAt')).toBe(false)
  })

  it.each(READERS)('$file builds its money received from the one definition', (reader) => {
    expect(withoutComments(readerCode(reader)), reader.file).toMatch(reader.uses)
  })

  it.each(READERS)('$file writes no filter of its own for it', (reader) => {
    const own = codeLines(readerCode(reader))
      .filter(({ text }) => OWN_FILTER.test(text))
      .filter(({ text }) => !(reader.kept ?? []).some(([allowed]) => allowed.test(text)))
      .map(({ line, text }) => `${reader.file} (line ${line} of what is read)  ${text.trim()}`)

    expect(own, `these lines total payments on their own terms:\n${own.join('\n')}`).toEqual([])
  })

  it('routes/reports.ts keeps no day formatter of its own: it asks dayKey, the one helper', () => {
    const text = withoutComments(readFileSync(join(BACKEND_SRC, 'routes/reports.ts'), 'utf8'))

    expect(text).not.toMatch(/function ymd\b/)
    expect(text).toMatch(/\bdayKey\(/)
  })

  it('the definition lives in one file, and every reader imports it from there', () => {
    const definition = readFileSync(join(BACKEND_SRC, 'lib/received-payments.ts'), 'utf8')
    expect(withoutComments(definition)).toMatch(/export function receivedOn/)
    for (const { file } of READERS) {
      const text = withoutComments(readFileSync(join(BACKEND_SRC, file), 'utf8'))
      expect(text, file).toMatch(/from '(?:\.\.?\/)+(?:lib\/)?received-payments'/)
    }
  })
})

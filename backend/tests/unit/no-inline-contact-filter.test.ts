/**
 * Who may be texted is decided in ONE place (Task 8.12, P2-32).
 *
 * Eight outreach paths each wrote their own `eq(patients.doNotContact, false)`; when the clinic ruled
 * that an archived patient is left out of every outreach audience too, none of them knew, and Bulk SMS
 * kept texting patients the clinic had put away. The condition is now `contactablePatientsWhere()` in
 * `lib/comms-consent.ts` (not opted out AND not archived), and every audience builder asks it. This test
 * keeps a second copy from growing back by failing, with the file and line, when any other backend
 * source names the Drizzle column `patients.doNotContact` (or writes `"doNotContact"` into a raw SQL
 * fragment, which would go round the scan above).
 *
 * What it does not forbid, because none of it is an audience:
 *  - a property read on a row already loaded (`row.patient.doNotContact`: the lab notify refuses an opted
 *    out patient on the case's own patient, and the follow-up list drops one in code),
 *  - the schema definition and the zod body key of the patient form (`doNotContact: z.boolean()`),
 *  - writing the flag (a key in a `.set({ … })` or an insert is not `patients.doNotContact`).
 *
 * ONE exception, `lib/scheduler.ts`: `handlePatientReminder` selects `doNotContact: patients.doNotContact`
 * (and `archived`) for the ONE patient a due reminder belongs to, to close a reminder the SYSTEM queued
 * for a patient who was archived or opted out afterwards (Task 8.9, P2-37). That is a select-list entry
 * read for one known patient, not a condition that chooses who is texted, so it stays. The exception is
 * as narrow as it can be made: that file may name the column exactly once, as a select-list entry.
 *
 * Transactional texts (booking, confirmation, payment, a booked visit's reminders, the lab notify) are
 * not filtered for either flag, by decision; they never go through `contactablePatientsWhere()`.
 */
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, sourceFiles } from './_source-scan'

const CONSENT = join(BACKEND_SRC, 'lib', 'comms-consent.ts')
const SCHEDULER = join(BACKEND_SRC, 'lib', 'scheduler.ts')

const PATTERNS: Array<{ what: string; test: RegExp }> = [
  {
    what: 'the column patients.doNotContact',
    test: /(?<![A-Za-z0-9_.$])patients\s*\.\s*doNotContact(?![A-Za-z0-9_$])/,
  },
  { what: 'a raw SQL "doNotContact" column', test: /"doNotContact"/ },
]

/** `doNotContact: patients.doNotContact,` — a select-list entry. */
const PROJECTION = /^\s*doNotContact:\s*patients\.doNotContact,?\s*$/

function usesIn(text: string) {
  const hits: Array<{ line: number; what: string; text: string }> = []
  for (const { line, text: code } of codeLines(text)) {
    for (const p of PATTERNS) if (p.test.test(code)) hits.push({ line, what: p.what, text: code })
  }
  return hits
}

const where = (file: string) => relative(BACKEND_SRC, file).split(sep).join('/')

describe('who may be texted is decided in one place', () => {
  it('the scan can see each way the column is named (so it cannot go blind)', () => {
    const named = [
      'await db.select().from(patients).where(eq(patients.doNotContact, false))',
      '      where: eq(patients.doNotContact, false),',
      '      doNotContact: patients.doNotContact,',
      '        eq( patients . doNotContact , false)',
      '    and(inArray(patients.id, ids), eq(patients.doNotContact, false))',
      'const open = sql`select id from "patients" where "doNotContact" = false`',
    ]
    for (const line of named) expect(usesIn(line), line).not.toHaveLength(0)

    const notNamed = [
      'if (composed.patient.doNotContact)',
      '.filter((a) => !a.patient?.doNotContact)',
      'const flag = row.patients.doNotContact',
      'doNotContact: z.boolean().optional(),',
      "doNotContact: boolean('doNotContact').default(false).notNull(),",
      '.set({ doNotContact: true })',
      'const mypatients = 1; mypatients.doNotContact',
      '// eq(patients.doNotContact, false) is why this helper exists',
      '/*\n * patients.doNotContact is explained here\n */\nconst x = 1',
    ]
    for (const text of notNamed) expect(usesIn(text), text).toHaveLength(0)
  })

  it('the exception is recognised by its shape, and only that', () => {
    expect(PROJECTION.test('      doNotContact: patients.doNotContact,')).toBe(true)
    expect(PROJECTION.test('doNotContact: patients.doNotContact')).toBe(true)
    expect(PROJECTION.test('    .where(eq(patients.doNotContact, false))')).toBe(false)
    expect(PROJECTION.test('      where: eq(patients.doNotContact, false),')).toBe(false)
  })

  it('reads the whole backend source', () => {
    expect(sourceFiles().length).toBeGreaterThan(200)
  })

  it('the Drizzle column `patients.doNotContact` appears only in `lib/comms-consent.ts`', () => {
    const found = sourceFiles()
      .filter((file) => file !== CONSENT)
      .flatMap((file) =>
        usesIn(readFileSync(file, 'utf8'))
          // The one narrow exception, checked on its own below.
          .filter((hit) => !(file === SCHEDULER && PROJECTION.test(hit.text)))
          .map((hit) => `${where(file)}:${hit.line}  ${hit.what}\n      ${hit.text.trim()}`)
      )
    expect(
      found,
      `ask contactablePatientsWhere() from lib/comms-consent.ts instead:\n${found.join('\n')}`
    ).toEqual([])
  })

  it('lib/comms-consent.ts is where the condition is written', () => {
    const uses = usesIn(readFileSync(CONSENT, 'utf8'))
    expect(uses.length).toBeGreaterThan(0)
    expect(readFileSync(CONSENT, 'utf8')).toContain('export function contactablePatientsWhere()')
  })

  it('the one exception: lib/scheduler.ts names the column once, as a select-list entry', () => {
    const uses = usesIn(readFileSync(SCHEDULER, 'utf8'))
    expect(uses.map((u) => u.text)).toHaveLength(1)
    expect(PROJECTION.test(uses[0].text), uses[0].text).toBe(true)
  })
})

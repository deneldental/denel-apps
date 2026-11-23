/**
 * Final-fix V-16 (second final review R5, finding 11) — a seventh birthday selector cannot appear.
 *
 * A patient's date of birth is required, so two routes store the placeholder 1900-01-01; matched by month
 * and day alone, every such patient "has a birthday" on 1 January. Six selectors were fixed one by one
 * (V-10, V-11) to ask `lib/patient-birthday.ts` (`birthdayOnWhere` / `hasRealBirthdayWhere` in SQL,
 * `isRealBirthDate` in JavaScript), each pinned by its own test. This is the rule itself: it reads the
 * backend source (comments out, with the real scanner the other guards use) and fails, naming the file
 * and line, when a file other than `lib/patient-birthday.ts` matches a patient's date of birth by month
 * and day (`TO_CHAR(… dob …)`, `EXTRACT(MONTH|DAY FROM … dob …)`, `dob.getMonth()` / `dob.getDate()`)
 * and does not also CALL one of the three helpers.
 *
 * Staff birthdays are not patients: `staff.birthDay` / `staff.birthMonth` are integers (NULL when unknown),
 * name no `dob`, and do not trip it. `EXTRACT(YEAR FROM AGE(dob))` (an age) is not a month-and-day match.
 */
import { readFileSync } from 'node:fs'
import { relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, sourceFiles } from './_source-scan'

const HELPER_FILE = 'lib/patient-birthday.ts'

/** A month-and-day match on a date of birth, in SQL or in JavaScript. */
const MONTH_AND_DAY_ON_DOB: RegExp[] = [
  /\bTO_CHAR\s*\([^)]*\bdob\b/i,
  /\bEXTRACT\s*\(\s*(?:MONTH|DAY)\s+FROM\b[^)]*\bdob\b/i,
  /\bdob\s*\.\s*get(?:UTC)?(?:Month|Date)\s*\(/,
]

/** What makes such a selector right: it calls the rule's helper (a call, not an import or a comment). */
const CALLS_THE_HELPER = /\b(?:hasRealBirthdayWhere|birthdayOnWhere|isRealBirthDate)\s*\(/

/** The lines of `text` that match a patient's date of birth by month and day, and whether it asks the helper. */
function scan(text: string) {
  const lines = codeLines(text)
  const matches = lines.filter((l) => MONTH_AND_DAY_ON_DOB.some((re) => re.test(l.text)))
  const asksHelper = lines.some((l) => CALLS_THE_HELPER.test(l.text))
  return { matches, asksHelper }
}

describe('every month-and-day match on a patient’s date of birth asks the placeholder rule', () => {
  it('the scan can see each kind of selector, and ignores a comment, a staff birthday and an age (so it cannot go blind)', () => {
    const selectors = [
      "sql`TO_CHAR(${patients.dob}, 'MMDD') BETWEEN ${a} AND ${b}`",
      'sql`EXTRACT(MONTH FROM ${patients.dob}) = ${month}`',
      'sql`extract(day from ${p.dob}) = ${day}`',
      'return dob.getMonth() + 1 === checkMonth',
      'const d = dob.getUTCDate()',
    ]
    for (const line of selectors) expect(scan(line).matches, line).toHaveLength(1)

    for (const line of [
      "// TO_CHAR(patients.dob, 'MMDD') is what the old list did",
      '/* EXTRACT(MONTH FROM patients.dob) */',
      'eq(staff.birthMonth, start.getMonth() + 1)',
      'sql`(${staff.birthMonth} * 100 + ${staff.birthDay})`',
      'sql`EXTRACT(YEAR FROM AGE(${patients.dob}))::int`',
    ]) {
      expect(scan(line).matches, line).toHaveLength(0)
    }

    // Only a CALL of a helper counts: not a comment, not an import.
    expect(scan('const x = birthdayOnWhere(1, 2)').asksHelper).toBe(true)
    expect(scan('.where(hasRealBirthdayWhere())').asksHelper).toBe(true)
    expect(scan('if (!isRealBirthDate(p.dob)) return false').asksHelper).toBe(true)
    expect(scan("import { birthdayOnWhere } from './patient-birthday'").asksHelper).toBe(false)
    expect(scan('// hasRealBirthdayWhere() would be right here').asksHelper).toBe(false)
  })

  it('finds the six selectors that were fixed (the guard is not looking at nothing)', () => {
    const files = new Map<string, number>()
    for (const file of sourceFiles()) {
      const name = relative(BACKEND_SRC, file).split(sep).join('/')
      const text = readFileSync(file, 'utf8')
      if (!/dob/i.test(text)) continue
      const { matches } = scan(text)
      if (matches.length > 0) files.set(name, matches.length)
    }

    // The helper itself, the scheduler's birthday text, the CRM list and audience, the Overview alerts and
    // the Birthday SMS list. (The auto-queue states its month and day through `birthdayOnWhere`.)
    for (const name of [HELPER_FILE, 'routes/crm.ts', 'routes/dashboard.ts', 'routes/sms.ts']) {
      expect([...files.keys()], name).toContain(name)
    }
  })

  it('no backend file other than lib/patient-birthday.ts matches a date of birth by month and day without asking it', () => {
    const offenders: string[] = []
    for (const file of sourceFiles()) {
      const name = relative(BACKEND_SRC, file).split(sep).join('/')
      if (name === HELPER_FILE) continue
      const text = readFileSync(file, 'utf8')
      if (!/dob/i.test(text)) continue // nothing to look at: no parse
      const { matches, asksHelper } = scan(text)
      if (matches.length === 0 || asksHelper) continue
      for (const m of matches) offenders.push(`${name}:${m.line}  ${m.text.trim()}`)
    }

    expect(
      offenders,
      `a placeholder date of birth (1900-01-01) must never count as a birthday: use birthdayOnWhere / hasRealBirthdayWhere (SQL) or isRealBirthDate (JavaScript) from lib/patient-birthday.ts:\n${offenders.join('\n')}`
    ).toEqual([])
  })
})

/**
 * Final-fix V-10 / V-11 — `lib/patient-birthday.ts`: a placeholder date of birth is no birthday.
 *
 * `patients.dob` is required, so two routes store the placeholder 1900-01-01 for a patient they make
 * without a birth date. The helper has two forms of one rule, so a selector can use whichever its code
 * allows: `hasRealBirthdayWhere()` / `birthdayOnWhere()` for the ones that filter in SQL (the scheduler's
 * birthday text, the CRM auto-queue, the CRM Birthdays list and audience segment, the Overview's alerts)
 * and `isRealBirthDate()` for the one that filters in JavaScript (the Birthday SMS list). This pins the
 * rule's edge, the year 1900, in both, and that the two forms name the same year; the database and the
 * function are asked about the same dates in tests/integration/birthday-placeholder-dob.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import {
  birthdayOnWhere,
  hasRealBirthdayWhere,
  isRealBirthDate,
  PLACEHOLDER_DOB_LAST_YEAR,
} from '../../src/lib/patient-birthday'

const utc = (iso: string) => new Date(iso)

describe('isRealBirthDate — the JavaScript form of the rule', () => {
  it('the year 1900 and every year before it is the placeholder, the first year after it is not', () => {
    expect(PLACEHOLDER_DOB_LAST_YEAR).toBe(1900)
    for (const iso of [
      '1850-06-15T00:00:00Z',
      '1899-12-31T23:59:59Z',
      '1900-01-01T00:00:00Z', // what an online booking's one-time patient is stored with
      '1900-12-31T23:59:59Z',
    ]) {
      expect(isRealBirthDate(utc(iso)), iso).toBe(false)
    }
    for (const iso of ['1901-01-01T00:00:00Z', '1904-02-29T00:00:00Z', '1990-06-15T00:00:00Z']) {
      expect(isRealBirthDate(utc(iso)), iso).toBe(true)
    }
  })

  it('reads the stored wall-clock year, as the database does, whatever the server’s zone', () => {
    // 1901-01-01 00:00 UTC is still 1900-12-31 in a zone behind UTC: the stored `timestamp` is the UTC text.
    expect(isRealBirthDate(new Date(Date.UTC(1901, 0, 1, 0, 0, 0)))).toBe(true)
    expect(isRealBirthDate(new Date(Date.UTC(1900, 11, 31, 23, 59, 59)))).toBe(false)
  })

  it('takes a date written as text too', () => {
    expect(isRealBirthDate('1900-01-01')).toBe(false)
    expect(isRealBirthDate('1901-01-01')).toBe(true)
    expect(isRealBirthDate('1990-06-15T00:00:00.000Z')).toBe(true)
  })

  it('no date, or a date that is not one, is not a birthday', () => {
    for (const value of [null, undefined, '', 'not a date', new Date('nope')]) {
      expect(isRealBirthDate(value as never), String(value)).toBe(false)
    }
  })
})

describe('the SQL form of the rule', () => {
  const dialect = new PgDialect()

  it('hasRealBirthdayWhere asks for a year after the placeholder year, as a parameter', () => {
    const { sql, params } = dialect.sqlToQuery(hasRealBirthdayWhere())

    expect(sql).toBe('EXTRACT(YEAR FROM "patients"."dob") > $1')
    // The same number the JavaScript form compares with: the two cannot name different years.
    expect(params).toEqual([PLACEHOLDER_DOB_LAST_YEAR])
  })

  it('birthdayOnWhere asks the month, the day and a real date', () => {
    const { sql, params } = dialect.sqlToQuery(birthdayOnWhere(3, 14))

    expect(sql).toContain('EXTRACT(MONTH FROM "patients"."dob") = $1')
    expect(sql).toContain('EXTRACT(DAY FROM "patients"."dob") = $2')
    expect(sql).toContain('EXTRACT(YEAR FROM "patients"."dob") > $3')
    expect(params).toEqual([3, 14, PLACEHOLDER_DOB_LAST_YEAR])
  })
})

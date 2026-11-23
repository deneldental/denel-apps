/**
 * Who "has a birthday today": ONE condition for every selector that matches a patient's date of birth by
 * month and day (final-fix V-10).
 *
 * `patients.dob` is required, so the two routes that make a patient without asking for one store the
 * placeholder 1900-01-01: the one-time patient of an online booking (`routes/website-bookings.ts`, who
 * HAS a phone) and the quick-made patients of Ledger Adjustments (`routes/ledger-adjustments.ts`).
 * Matched by month and day alone, every one of them "has a birthday" on 1 January, and the birthday
 * text would go to each of them. A date of birth in the year 1900 or earlier is never a real one (no
 * living patient has it), so it never counts as a birthday; a patient born in 1901 does.
 *
 * The scheduler's birthday text (`lib/scheduler.ts`) and the CRM auto-queue (`lib/crm-autoqueue.ts`) both
 * ask `birthdayOnWhere`, so the two can never disagree about who has a birthday. Needs `patients` in the
 * query's FROM or JOIN.
 */

import { and, type SQL, sql } from 'drizzle-orm'
import { patients } from '../db/schema/patients'

/** A date of birth in this year, or any earlier one, is the placeholder and not a birthday. */
export const PLACEHOLDER_DOB_LAST_YEAR = 1900

/** The patient's date of birth is a real one: after the placeholder's year. */
export function hasRealBirthdayWhere(): SQL {
  return sql`EXTRACT(YEAR FROM ${patients.dob}) > ${PLACEHOLDER_DOB_LAST_YEAR}`
}

/**
 * The JavaScript form of the same rule, for a selector that filters in code instead of SQL (the Birthday SMS
 * list loads the patients and tests the month and day itself): is this a real date of birth? False for no
 * date, a value that is not a date, and the year 1900 or earlier. The year is the stored wall-clock year
 * (`getUTCFullYear`), as Postgres reads the `timestamp` column, so the two forms agree on every value, the
 * last second of 1900 and the first of 1901 included (tests/integration/birthday-placeholder-dob.test.ts
 * asks the database and this function about the same dates).
 */
export function isRealBirthDate(dob: Date | string | number | null | undefined): boolean {
  if (dob === null || dob === undefined || dob === '') return false
  const date = dob instanceof Date ? dob : new Date(dob)
  if (Number.isNaN(date.getTime())) return false
  return date.getUTCFullYear() > PLACEHOLDER_DOB_LAST_YEAR
}

/** The patient has a birthday on this month (1-12) and day: the month and the day match and the date is real. */
export function birthdayOnWhere(month: number, day: number): SQL {
  return and(
    sql`EXTRACT(MONTH FROM ${patients.dob}) = ${month}`,
    sql`EXTRACT(DAY FROM ${patients.dob}) = ${day}`,
    hasRealBirthdayWhere()
  ) as SQL
}

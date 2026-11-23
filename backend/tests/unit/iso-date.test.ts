/**
 * Task 8.5, fix round 1 (review Minor 2) — `isIsoDate` is exact.
 *
 * It was `YYYY-MM-DD` plus `Date.parse(...)` not being NaN, and V8 rolls an impossible day over
 * (`2026-02-31` is read as 3 March), so `?date=2026-02-31` passed the check, Postgres refused
 * `'2026-02-31'::date`, and the caller got a logged 500 instead of a 400. A day is valid when it is
 * written `YYYY-MM-DD` and is a day of the calendar: reading it back gives the same text.
 *
 * Its callers (`routes/reports.ts`): `GET /daily-payments`, `POST /waivers` and `GET /period-summary`.
 * Each of them turns a refusal into a 400, so a stricter check only turns what was a 500 into a 400.
 */
import { describe, expect, it } from 'vitest'
import { isIsoDate } from '../../src/lib/period-report-service'

describe('isIsoDate', () => {
  it.each([
    ['an ordinary day', '2026-11-10'],
    ['the first of the year', '2026-01-01'],
    ['the last of the year', '2026-12-31'],
    ['the last day of a 30-day month', '2026-04-30'],
    ['a leap day', '2024-02-29'],
    ['a leap day of a century divisible by 400', '2000-02-29'],
    ['a far-future day', '2098-07-21'],
  ])('accepts %s', (_what, value) => {
    expect(isIsoDate(value)).toBe(true)
  })

  it.each([
    ['31 February', '2026-02-31'],
    ['30 February', '2026-02-30'],
    ['31 April', '2026-04-31'],
    ['31 June', '2026-06-31'],
    ['29 February of a year that has none', '2025-02-29'],
    ['29 February of a century not divisible by 400', '1900-02-29'],
    ['month 13', '2026-13-01'],
    ['month 00', '2026-00-10'],
    ['day 00', '2026-11-00'],
    ['day 32', '2026-01-32'],
    ['year 0000, which no database has', '0000-01-01'],
  ])('refuses %s', (_what, value) => {
    expect(isIsoDate(value)).toBe(false)
  })

  it.each([
    ['nothing', ''],
    ['a word', 'tomorrow'],
    ['a day without its zeros', '2026-2-3'],
    ['a day with one digit', '2026-11-1'],
    ['no dashes', '20261110'],
    ['slashes', '2026/11/10'],
    ['a day-first date', '10-11-2026'],
    ['a date with a time', '2026-11-10T00:00:00Z'],
    ['a date with a space before it', ' 2026-11-10'],
    ['a date with a space after it', '2026-11-10 '],
    ['a date with a line break after it', '2026-11-10\n'],
    ['a five-digit year', '12026-11-10'],
  ])('refuses %s', (_what, value) => {
    expect(isIsoDate(value)).toBe(false)
  })
})

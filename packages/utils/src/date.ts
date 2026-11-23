// Date formatting — locale-agnostic, used for receipts, PDFs, and UI labels.
//
// R1: formatting is pinned to the clinic's timezone (Africa/Accra, UTC+0) via
// `Intl.DateTimeFormat`, NOT the runtime's local time. The previous version
// used `Date.getDate()/getHours()` etc. — local-timezone getters — so a
// backend-issued UTC timestamp near midnight could render as a different
// *day* on a non-UTC dev/staging machine (code-report-v1.md L8).

export const CLINIC_TIME_ZONE = 'Africa/Accra'

const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: CLINIC_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

const DATE_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: CLINIC_TIME_ZONE,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value == null || value === '') return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * Format a date as `'15 Mar 2026'` in clinic time. Returns '' for invalid input.
 */
export function formatDate(value: Date | string | number | null | undefined): string {
  const d = toDate(value)
  if (!d) return ''
  return DATE_FMT.format(d)
}

/**
 * Format a date with time as `'15 Mar 2026, 14:32'` (24-hour) in clinic time.
 */
export function formatDateTime(value: Date | string | number | null | undefined): string {
  const d = toDate(value)
  if (!d) return ''
  // en-GB renders this as "15 Mar 2026, 14:32".
  return DATE_TIME_FMT.format(d)
}

/** `date`'s wall-clock reading (Y/M/D/H/M/S) as it appears in `timeZone`. */
function readInZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  }
}

/**
 * `timeZone`'s UTC offset, in ms, at the instant `date` represents.
 *
 * The zone's wall clock is read in whole seconds, so it is set against the instant's whole seconds: with
 * the instant's own milliseconds left in, the offset came out as minus those milliseconds, and the
 * midnight `zonedStartOfDay` built from it carried them (00:15:41.537 had the "midnight" 00:00:00.537).
 * `Math.floor`, not truncation towards zero, so an instant before 1970 (a negative count) takes the
 * second it lies in.
 */
function utcOffsetMs(date: Date, timeZone: string): number {
  const z = readInZone(date, timeZone)
  const asIfUTC = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second)
  return asIfUTC - Math.floor(date.getTime() / 1000) * 1000
}

/**
 * Midnight of `date`'s calendar day *in `timeZone`* (default: clinic time),
 * as an absolute instant — not the server process's local midnight, and not
 * the caller's. Scheduling's "is this appointment in the past" checks used
 * `new Date(); setHours(0,0,0,0)`, which answers "midnight where this Node
 * process happens to be running" — silently wrong the moment the host (or a
 * test's `TZ`) isn't the clinic's. Exact for any fixed-offset zone (Accra
 * has no DST); a DST-observing zone could be off by the transition's delta
 * for a `date` that falls exactly on transition day, which doesn't apply
 * here.
 */
export function zonedStartOfDay(
  date: Date = new Date(),
  timeZone: string = CLINIC_TIME_ZONE
): Date {
  const { year, month, day } = readInZone(date, timeZone)
  const utcMidnightOfThatCalendarDay = Date.UTC(year, month - 1, day)
  return new Date(utcMidnightOfThatCalendarDay - utcOffsetMs(date, timeZone))
}

/**
 * A person's age in WHOLE years on `asOf` (default: now), counted on the calendar in clinic time: a
 * birth date is a day, not an instant, so neither the hour nor the machine's zone moves it. The
 * birthday counts from the first minute of its day; born on 29 February, it is reached on 1 March in a
 * year that has no 29 February. A baby under a year is `0`.
 *
 * `null` when there is nothing to count: no birth date, a date that is not one, or a birth after
 * `asOf` (a typing mistake, not a negative age).
 */
export function ageInYears(
  dob: Date | string | number | null | undefined,
  asOf?: Date | string | number
): number | null {
  const born = toDate(dob)
  const on = asOf === undefined ? new Date() : toDate(asOf)
  if (!born || !on) return null

  const birth = readInZone(born, CLINIC_TIME_ZONE)
  const today = readInZone(on, CLINIC_TIME_ZONE)
  const birthdayReached = today.month * 100 + today.day >= birth.month * 100 + birth.day
  const years = today.year - birth.year - (birthdayReached ? 0 : 1)
  return years < 0 ? null : years
}

// ── Days and times in patient texts ─────────────────────────────────────────────
//
// Batch B1, 3-4. Every text that names a day or a time (appointment scheduled / reminder /
// confirmation link, on-booking, birthday and patient reminders, the task, lab and compliance
// texts) writes it through these, so a patient reads one form whichever screen sent it and what an
// admin previews in the CRM is what is sent. Pinned to en-GH and the clinic's zone: the server's
// default locale (en-US on the production image reads 11/3/2026, which a Ghanaian takes as 11
// March) and its TZ do not matter. The formatters are built once.

const SMS_DAY_FMT = new Intl.DateTimeFormat('en-GH', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: CLINIC_TIME_ZONE,
})

const SMS_TIME_FMT = new Intl.DateTimeFormat('en-GH', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: CLINIC_TIME_ZONE,
})

const SMS_DATE_FMT = new Intl.DateTimeFormat('en-GH', {
  day: 'numeric',
  month: 'short',
  timeZone: CLINIC_TIME_ZONE,
})

const SMS_DATE_YEAR_FMT = new Intl.DateTimeFormat('en-GH', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: CLINIC_TIME_ZONE,
})

// The clock of a note's stamp, 24 hours. `hourCycle: 'h23'` and not `hour12: false`: that reads midnight
// as "24:05" in en-GH, this reads it "00:05".
const STAMP_TIME_FMT = new Intl.DateTimeFormat('en-GH', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: CLINIC_TIME_ZONE,
})

/**
 * Some ICU releases put a (narrow) no-break space before am/pm. It is not a GSM-7 character, so
 * one in a text would turn it into a UCS-2 message (70 characters a segment instead of 160).
 */
function plainSpaces(text: string): string {
  return text.replace(/[\u00a0\u202f]/g, ' ')
}

function textDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value)
}

/**
 * A day and a time as the patient texts write them, in clinic time: `Tue, 3 Nov` and `10:30 am`
 * (no seconds, no leading zero). Throws a RangeError for an invalid date — a text is not sent with
 * "Invalid Date" in it.
 */
export function clinicDayAndTime(value: Date | string | number): { date: string; time: string } {
  const d = textDate(value)
  return { date: plainSpaces(SMS_DAY_FMT.format(d)), time: plainSpaces(SMS_TIME_FMT.format(d)) }
}

/**
 * A calendar date as the staff and lab texts write it, in clinic time: `3 Nov 2026`, or `3 Nov`
 * with `{ year: false }` (a task's due date). Throws a RangeError for an invalid date.
 */
export function clinicDate(
  value: Date | string | number,
  options: { year?: boolean } = {}
): string {
  const fmt = options.year === false ? SMS_DATE_FMT : SMS_DATE_YEAR_FMT
  return plainSpaces(fmt.format(textDate(value)))
}

/**
 * The stamp at the end of a visit's note, in clinic time: the day and short month as `clinicDate`
 * writes them (`10 Nov`, no year), a space, and the time in 24 hours (`18:42`, `00:05` at midnight).
 * It stands in notes where the raw ISO string used to (`Checked in without payment: follow-up (Sarah,
 * 10 Nov 18:42)`). Throws a RangeError for an invalid date.
 */
export function clinicStamp(value: Date | string | number): string {
  const d = textDate(value)
  return `${clinicDate(d, { year: false })} ${plainSpaces(STAMP_TIME_FMT.format(d))}`
}

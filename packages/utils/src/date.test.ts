import { afterEach, describe, expect, it, vi } from 'vitest'
import { ageInYears, clinicDate, clinicDayAndTime, clinicStamp, zonedStartOfDay } from './date'

/**
 * "No timezone safety net" audit finding (patient-records-and-scheduling-audit.md):
 * scheduling's past-date-lock used `new Date(); setHours(0,0,0,0)`, which is
 * midnight wherever the Node process happens to be running — not midnight in
 * the clinic's timezone. zonedStartOfDay is the fix: it computes midnight of
 * a calendar day in an explicit IANA zone, as an absolute instant.
 */
describe('zonedStartOfDay', () => {
  it('returns clinic (Africa/Accra, UTC+0) midnight for an instant that day', () => {
    const start = zonedStartOfDay(new Date('2026-03-15T14:32:00Z'))
    expect(start.toISOString()).toBe('2026-03-15T00:00:00.000Z')
  })

  it('does not roll over to the next day for a time just before UTC midnight', () => {
    const start = zonedStartOfDay(new Date('2026-03-15T23:59:59Z'))
    expect(start.toISOString()).toBe('2026-03-15T00:00:00.000Z')
  })

  it('rolls over exactly at Accra midnight', () => {
    const start = zonedStartOfDay(new Date('2026-03-16T00:00:00Z'))
    expect(start.toISOString()).toBe('2026-03-16T00:00:00.000Z')
  })

  it('computes midnight in an explicit positive-offset zone (Asia/Tokyo, UTC+9)', () => {
    // 2026-03-15T20:00Z is 2026-03-16T05:00 in Tokyo — already the next
    // calendar day there. Tokyo midnight for that day is 2026-03-15T15:00Z.
    const start = zonedStartOfDay(new Date('2026-03-15T20:00:00Z'), 'Asia/Tokyo')
    expect(start.toISOString()).toBe('2026-03-15T15:00:00.000Z')
  })

  it('computes midnight in an explicit negative-offset zone (Etc/GMT+5, UTC-5)', () => {
    // 2026-03-15T03:00Z is 2026-03-14T22:00 in UTC-5 — still the previous
    // calendar day there. That zone's midnight for that day is 2026-03-14T05:00Z.
    const start = zonedStartOfDay(new Date('2026-03-15T03:00:00Z'), 'Etc/GMT+5')
    expect(start.toISOString()).toBe('2026-03-14T05:00:00.000Z')
  })

  it('defaults to the current instant when no date is passed', () => {
    const before = Date.now()
    const start = zonedStartOfDay()
    expect(start.getTime()).toBeLessThanOrEqual(before)
  })

  /**
   * The offset used to be worked out as the zone's wall clock (whole seconds) minus the instant's TOTAL
   * milliseconds, so it came out as minus the instant's milliseconds, and "midnight" of 00:15:41.537 was
   * 00:00:00.537. A visit at exactly 00:00:00.000 then read as past for anyone but an administrator, in the
   * first half hour after midnight, whichever millisecond the check happened to run at.
   */
  describe('the milliseconds of the instant', () => {
    const midnightOf = (iso: string, zone?: string) =>
      zonedStartOfDay(new Date(iso), zone).toISOString()

    it('are no part of midnight: 00:15:41.537 has the midnight 00:00:00.000', () => {
      expect(midnightOf('2026-11-14T00:15:41.537Z')).toBe('2026-11-14T00:00:00.000Z')
    })

    it('midnight itself is its own midnight, exactly', () => {
      expect(midnightOf('2026-11-14T00:00:00.000Z')).toBe('2026-11-14T00:00:00.000Z')
      expect(midnightOf('2026-11-14T00:00:00.001Z')).toBe('2026-11-14T00:00:00.000Z')
    })

    it('23:59:59.999 is still that day, and its midnight has no milliseconds', () => {
      expect(midnightOf('2026-11-14T23:59:59.999Z')).toBe('2026-11-14T00:00:00.000Z')
    })

    it('every millisecond of a second leaves the same midnight', () => {
      for (const ms of [0, 1, 250, 499, 500, 537, 998, 999]) {
        const instant = `2026-11-14T13:45:12.${String(ms).padStart(3, '0')}Z`
        expect(midnightOf(instant), instant).toBe('2026-11-14T00:00:00.000Z')
      }
    })

    it('a date before 1970 (a negative instant) gets its exact midnight too', () => {
      // The milliseconds of a negative instant belong to the second BEFORE it counts forward from, so
      // the whole seconds must be floored, not truncated towards zero.
      expect(midnightOf('1969-12-31T23:59:58.500Z')).toBe('1969-12-31T00:00:00.000Z')
      expect(zonedStartOfDay(new Date(-1)).toISOString()).toBe('1969-12-31T00:00:00.000Z')
      expect(zonedStartOfDay(new Date(-1000)).toISOString()).toBe('1969-12-31T00:00:00.000Z')
      expect(zonedStartOfDay(new Date(-1001)).toISOString()).toBe('1969-12-31T00:00:00.000Z')
      expect(midnightOf('1960-06-15T12:34:56.789Z')).toBe('1960-06-15T00:00:00.000Z')
      // And the epoch itself.
      expect(zonedStartOfDay(new Date(0)).toISOString()).toBe('1970-01-01T00:00:00.000Z')
    })

    it('stay out of midnight in another zone: Asia/Tokyo (UTC+9), Etc/GMT+5 (UTC-5), Asia/Kolkata (UTC+5:30)', () => {
      // The same instants as the whole-second cases above, now with milliseconds.
      expect(midnightOf('2026-03-15T20:00:00.123Z', 'Asia/Tokyo')).toBe('2026-03-15T15:00:00.000Z')
      expect(midnightOf('2026-03-15T03:00:00.999Z', 'Etc/GMT+5')).toBe('2026-03-14T05:00:00.000Z')
      // 20:00Z is 01:30 on 16 March in Kolkata; its midnight is 18:30Z the evening before.
      expect(midnightOf('2026-03-15T20:00:00.250Z', 'Asia/Kolkata')).toBe(
        '2026-03-15T18:30:00.000Z'
      )
      // A date before 1970 in a zone ahead of UTC.
      expect(midnightOf('1969-12-31T20:00:00.500Z', 'Asia/Tokyo')).toBe('1969-12-31T15:00:00.000Z')
    })
  })
})

/**
 * Batch B1, 3-4: ONE way to write a day and a time in a patient text. Four senders each wrote
 * their own (a bare `toLocaleDateString()` that reads 11/3/2026 on a US-locale server, seconds in
 * the on-booking text, the CRM previews a fourth form), so what an admin previewed was not what a
 * patient got. Pinned to en-GH and the clinic's zone: the machine's locale and TZ do not matter.
 */
// Node reads TZ again when it is assigned but not when it is deleted, so the zone the test run
// started in is captured and put back by assignment.
const SERVER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
function restoreTZ() {
  process.env.TZ = SERVER_ZONE
}

/**
 * `./date` loaded as a server in `zone` would load it. The helpers build their formatters once, when
 * the module loads, and a formatter without a `timeZone` takes the server's zone at THAT moment — so
 * a test that only changes TZ after the import proves nothing about the pinning.
 */
async function dateModuleIn(zone: string): Promise<typeof import('./date')> {
  process.env.TZ = zone
  vi.resetModules()
  return import('./date')
}

describe('clinicDayAndTime', () => {
  afterEach(restoreTZ)

  it('writes a day and a time the way the texts do, for a fixed instant', () => {
    expect(clinicDayAndTime(new Date('2026-11-03T10:30:00Z'))).toEqual({
      date: 'Tue, 3 Nov',
      time: '10:30 am',
    })
  })

  it('writes the afternoon, midnight and noon without a leading zero or seconds', () => {
    expect(clinicDayAndTime(new Date('2026-11-03T15:05:09Z')).time).toBe('3:05 pm')
    expect(clinicDayAndTime(new Date('2026-11-03T00:05:00Z')).time).toBe('12:05 am')
    expect(clinicDayAndTime(new Date('2026-11-03T12:00:00Z')).time).toBe('12:00 pm')
  })

  it('reads the clinic’s calendar day, whatever zone the server runs in', async () => {
    // 2026-11-03T00:05Z is 3 Nov in Accra but 2 Nov (12:05 pm) in UTC-12.
    const west = await dateModuleIn('Etc/GMT+12')
    expect(west.clinicDayAndTime(new Date('2026-11-03T00:05:00Z'))).toEqual({
      date: 'Tue, 3 Nov',
      time: '12:05 am',
    })
    // …and 23:55Z is still 3 Nov in Accra, and already 4 Nov in UTC+14.
    const east = await dateModuleIn('Etc/GMT-14')
    expect(east.clinicDayAndTime(new Date('2026-11-03T23:55:00Z'))).toEqual({
      date: 'Tue, 3 Nov',
      time: '11:55 pm',
    })
  })

  it('uses only plain characters, so a text stays one GSM-7 segment', () => {
    for (const iso of ['2026-11-03T10:30:00Z', '2026-11-03T15:05:00Z', '2026-12-25T00:00:00Z']) {
      const { date, time } = clinicDayAndTime(new Date(iso))
      expect(`${date} ${time}`).toMatch(/^[\x20-\x7e]+$/)
    }
  })

  it('refuses an invalid date rather than writing "Invalid Date" into a text', () => {
    expect(() => clinicDayAndTime(new Date('not a date'))).toThrow(RangeError)
  })

  it('turns a no-break space before am/pm (some ICU releases write one) into a plain space', () => {
    // Not a GSM-7 character: one in a text would make it a UCS-2 message, 70 characters a segment.
    const original = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'format')
    Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
      configurable: true,
      get: () => () => '3:05\u202fpm\u00a0.',
    })
    try {
      expect(clinicDayAndTime(new Date('2026-11-03T15:05:00Z')).time).toBe('3:05 pm .')
    } finally {
      Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', original as PropertyDescriptor)
    }
  })
})

describe('clinicDate', () => {
  it('writes a calendar date with the year, or without it', () => {
    const d = new Date('2026-11-03T10:30:00Z')
    expect(clinicDate(d)).toBe('3 Nov 2026')
    expect(clinicDate(d, { year: false })).toBe('3 Nov')
  })

  afterEach(restoreTZ)

  it('reads the clinic’s calendar day, whatever zone the server runs in', async () => {
    const west = await dateModuleIn('Etc/GMT+12')
    expect(west.clinicDate(new Date('2026-11-03T00:05:00Z'))).toBe('3 Nov 2026')
    expect(west.clinicDate(new Date('2026-11-03T00:05:00Z'), { year: false })).toBe('3 Nov')
    const east = await dateModuleIn('Etc/GMT-14')
    expect(east.clinicDate(new Date('2026-11-03T23:55:00Z'))).toBe('3 Nov 2026')
  })
})

/**
 * Task 8.8 (P2-29): the stamp at the end of a visit's note, `(Sarah, 10 Nov 18:42)`: the day and short
 * month as `clinicDate` writes them, the time in 24 hours, both in the clinic's zone, whatever zone the
 * server runs in. It replaces the raw ISO string the notes used to carry (`[checked_in 2026-11-10T18:42:…Z]`).
 */
describe('clinicStamp', () => {
  afterEach(restoreTZ)

  it('clinicStamp writes day, month and 24-hour time in the clinic zone', () => {
    expect(clinicStamp(new Date('2026-11-10T18:42:00Z'))).toBe('10 Nov 18:42')
    expect(clinicStamp(new Date('2026-11-03T09:05:59Z'))).toBe('3 Nov 09:05')
    expect(clinicStamp(new Date('2026-12-25T23:59:00Z'))).toBe('25 Dec 23:59')
  })

  it('writes the first minutes of the day as 00:05, never 24:05', () => {
    // en-GH with `hour12: false` reads midnight as 24:05; `hourCycle: 'h23'` reads it as 00:05.
    expect(clinicStamp(new Date('2026-11-03T00:05:00Z'))).toBe('3 Nov 00:05')
    expect(clinicStamp(new Date('2026-11-03T00:00:00Z'))).toBe('3 Nov 00:00')
    expect(clinicStamp(new Date('2026-11-03T00:05:00Z'))).not.toContain('24:')
  })

  it('has no year, no seconds and no ISO string in it', () => {
    const stamp = clinicStamp(new Date('2026-11-10T18:42:37.123Z'))
    expect(stamp).toBe('10 Nov 18:42')
    expect(stamp).not.toMatch(/2026|:37|T\d|Z$/)
  })

  it('uses only plain characters, so a note stays plain text', () => {
    for (const iso of ['2026-11-03T10:30:00Z', '2026-11-03T15:05:00Z', '2026-12-25T00:00:00Z']) {
      expect(clinicStamp(new Date(iso))).toMatch(/^[\x20-\x7e]+$/)
    }
  })

  it('reads the clinic’s calendar day and clock, whatever zone the server runs in', async () => {
    // 2026-11-03T00:05Z is 3 Nov 00:05 in Accra but 2 Nov in UTC-12.
    const west = await dateModuleIn('Etc/GMT+12')
    expect(west.clinicStamp(new Date('2026-11-03T00:05:00Z'))).toBe('3 Nov 00:05')
    // …and 23:55Z is still 3 Nov in Accra, and already 4 Nov in UTC+14.
    const east = await dateModuleIn('Etc/GMT-14')
    expect(east.clinicStamp(new Date('2026-11-03T23:55:00Z'))).toBe('3 Nov 23:55')
  })

  it('refuses an invalid date rather than writing "Invalid Date" into a note', () => {
    expect(() => clinicStamp(new Date('not a date'))).toThrow(RangeError)
  })
})

/**
 * Task 8.16 (P2-18): the patient's age on a printed prescription. Whole years, counted on the calendar
 * in the clinic's zone (a birth date is a day, not an instant), so the answer does not depend on the
 * machine's zone or on the hour. The portal worked it out five ways, two of them by dividing
 * milliseconds by 365.25, which is a day out around a birthday.
 */
describe('ageInYears', () => {
  afterEach(restoreTZ)

  it('on a birthday', () => {
    // The tenth birthday is the day itself, from its first minute to its last.
    expect(ageInYears('2016-11-10', new Date('2026-11-10T00:00:00Z'))).toBe(10)
    expect(ageInYears('2016-11-10', new Date('2026-11-10T23:59:59Z'))).toBe(10)
  })

  it('the day before', () => {
    expect(ageInYears('2016-11-10', new Date('2026-11-09T23:59:59Z'))).toBe(9)
    expect(ageInYears('2016-11-10', new Date('2026-11-09T12:00:00Z'))).toBe(9)
  })

  it('a leap day', () => {
    // Born 29 February 2000: in a year with no 29 February the birthday is reached on 1 March.
    expect(ageInYears('2000-02-29', '2025-02-28')).toBe(24)
    expect(ageInYears('2000-02-29', '2025-03-01')).toBe(25)
    // In a leap year it is the leap day itself.
    expect(ageInYears('2000-02-29', '2024-02-28')).toBe(23)
    expect(ageInYears('2000-02-29', '2024-02-29')).toBe(24)
  })

  it('reads a baby under a year as 0, not as nothing', () => {
    expect(ageInYears('2026-06-01', '2026-11-10')).toBe(0)
    expect(ageInYears('2026-11-10', '2026-11-10')).toBe(0)
  })

  it('takes a birth date as a Date, a timestamp or text, with the same answer', () => {
    const asOf = new Date('2026-11-10T09:00:00Z')
    expect(ageInYears(new Date('2016-11-10T00:00:00Z'), asOf)).toBe(10)
    expect(ageInYears(Date.UTC(2016, 10, 10), asOf)).toBe(10)
    expect(ageInYears('2016-11-10T00:00:00.000Z', asOf)).toBe(10)
  })

  it('counts from now when no day is given', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-10T09:00:00Z'))
      expect(ageInYears('2016-11-10')).toBe(10)
      expect(ageInYears('2016-11-11')).toBe(9)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers null for no date, a date that is not one, or a birth after the day asked', () => {
    expect(ageInYears(null)).toBeNull()
    expect(ageInYears(undefined)).toBeNull()
    expect(ageInYears('')).toBeNull()
    expect(ageInYears('not a date')).toBeNull()
    expect(ageInYears('2016-11-10', 'not a date')).toBeNull()
    // A birth date in the future is a typing mistake, not a negative age.
    expect(ageInYears('2026-11-11', '2026-11-10')).toBeNull()
  })

  it('reads the clinic’s calendar day, whatever zone the server runs in', async () => {
    // 2026-11-09T23:30Z is still 9 Nov in Accra (age 9) but already 10 Nov in UTC+14 (age 10).
    const east = await dateModuleIn('Etc/GMT-14')
    expect(east.ageInYears('2016-11-10', new Date('2026-11-09T23:30:00Z'))).toBe(9)
    // And 00:30Z on the 10th is the 10th in Accra but still the 9th in UTC-12.
    const west = await dateModuleIn('Etc/GMT+12')
    expect(west.ageInYears('2016-11-10', new Date('2026-11-10T00:30:00Z'))).toBe(10)
  })
})

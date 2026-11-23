/**
 * Task 8.16 (P2-18) — who a printed prescription says it was prescribed by, and the number it carries.
 *
 * A pharmacy reads "Prescribed by: Dr. X" and "Reg. No.: …" on the paper. Both belong to the person who
 * WROTE the prescription stage (`case_stages.createdById`), not to whoever opens the sheet and prints it.
 * They come from two scalar subselects, so a stage stays ONE row whatever the person has on file:
 *
 *   - they read TWO columns of `specialists` (the name and the registration number), never the row, which
 *     also holds the TIN, the commission and the payout details;
 *   - they are correlated on the stage's author and carry nothing from the request;
 *   - they answer at most one value per stage, and from the SAME specialist were a login ever to own
 *     several rows (the database allows one: the partial unique index `specialists_user_id_unique`, which
 *     the DB-backed test proves, so the order below is belt and braces).
 *
 * DB-free: the SQL is rendered and read as text; the real execution, against rows, is in
 * tests/integration/prescription-stages.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import {
  prescriberOf,
  prescriberRegistrationNumber,
  prescriberSpecialistName,
} from '../../src/lib/prescriber'

/** The SQL a fragment renders to, whitespace tidied so the assertions read the statement, not its layout. */
const render = (fragment: Parameters<PgDialect['sqlToQuery']>[0]) => {
  const { sql, params } = new PgDialect().sqlToQuery(fragment)
  return { sql: sql.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim(), params }
}

/** The ORDER BY clause of the specialist subselect, which is what makes the pick deterministic. */
const orderBy = (text: string) => text.slice(text.indexOf('order by'), text.indexOf('limit 1'))

describe('the prescriber subselects', () => {
  const name = render(prescriberSpecialistName)
  const number = render(prescriberRegistrationNumber)

  it('read two columns of specialists only, the name and the registration number, never the row', () => {
    expect(name.sql).toMatch(/^\(select "specialists"\."name" from "specialists" /)
    expect(number.sql).toContain('"specialists"."registration_number"')
    // Nothing else of the specialist: not the TIN, the commission, the payout details, the contacts.
    for (const text of [name.sql, number.sql]) {
      for (const column of [
        'tin',
        'default_commission_rate',
        'withholding_tax_rate',
        'payout_method',
        'payout_account_details',
        'contact_email',
        'contact_phone',
        'gcal_calendar_id',
        'profile_image',
      ]) {
        expect(text, column).not.toContain(`"${column}"`)
      }
      expect(text).not.toMatch(/select\s+\*/i)
    }
  })

  it('the number falls back to the license number of a seed-shaped doctor, blank text counting as none', () => {
    expect(number.sql).toMatch(/^coalesce\(/)
    expect(number.sql).toContain('"doctors"."licenseNumber"')
    expect(number.sql).toContain('"doctors"."userId" = "case_stages"."createdById"')
    // A blank or spaces-only number is "not entered", for the specialist (in the select list and in the
    // ORDER BY that puts the specialist that has one first) and for the doctor alike.
    expect(number.sql.match(/nullif\(btrim\(/g)).toHaveLength(3)
  })

  it('are correlated on the person who wrote the stage, with nothing from the request in them', () => {
    for (const text of [name, number]) {
      expect(text.sql).toContain('"specialists"."user_id" = "case_stages"."createdById"')
      expect(text.params).toEqual([])
    }
  })

  it('answer at most one value per stage, so the stage stays one row', () => {
    expect(name.sql).toMatch(/ limit 1\)$/)
    // The specialist subselect and the doctor subselect of the number each end in `limit 1`.
    expect(number.sql.match(/limit 1/g)).toHaveLength(2)
  })

  it('read the same specialist when a login owns several: the one with a number first, then an active one, then the oldest', () => {
    const specialistOrder = orderBy(name.sql)
    expect(specialistOrder).toContain('"specialists"."is_active" desc')
    expect(specialistOrder).toContain('"specialists"."created_at"')
    expect(specialistOrder).toContain('"specialists"."id"')
    // The name and the number share one ORDER BY, so they are read from one row, with `id` as the last tiebreak.
    expect(orderBy(number.sql)).toBe(specialistOrder)
    expect(specialistOrder.trim().endsWith('"specialists"."id"')).toBe(true)
  })
})

describe('prescriberOf', () => {
  const row = (over: Partial<Parameters<typeof prescriberOf>[0]> = {}) => ({
    prescriberName: 'Efua Mensah',
    prescriberRegistrationNumber: 'MDC/12345',
    createdByName: 'Efua M.',
    createdByRoleId: 'doctor',
    ...over,
  })

  it('names the specialist the stage was written by, with the title, and gives their number', () => {
    expect(prescriberOf(row())).toEqual({
      name: 'Dr. Efua Mensah',
      registrationNumber: 'MDC/12345',
    })
  })

  it('does not put a second title on a name that already has one', () => {
    expect(prescriberOf(row({ prescriberName: 'Dr. Efua Mensah' })).name).toBe('Dr. Efua Mensah')
    expect(prescriberOf(row({ prescriberName: 'DR kofi asante' })).name).toBe('DR kofi asante')
    // Drew is a name, not a title.
    expect(prescriberOf(row({ prescriberName: 'Drew Mensah' })).name).toBe('Dr. Drew Mensah')
  })

  it('a seed-shaped doctor (a login with the doctor role and no specialist) is named by the login, with the title', () => {
    expect(prescriberOf(row({ prescriberName: null, createdByName: 'Kojo Asante' }))).toEqual({
      name: 'Dr. Kojo Asante',
      registrationNumber: 'MDC/12345',
    })
  })

  it('someone who is not a doctor keeps their own name, with no title: nobody is made a doctor by writing a stage', () => {
    expect(
      prescriberOf(
        row({
          prescriberName: null,
          prescriberRegistrationNumber: null,
          createdByName: 'Ama Boateng',
          createdByRoleId: 'receptionist',
        })
      )
    ).toEqual({ name: 'Ama Boateng', registrationNumber: null })
  })

  it('an administrator who is also a specialist is a doctor on the paper: the specialist row decides', () => {
    expect(prescriberOf(row({ createdByRoleId: 'admin', createdByName: 'Owner Login' })).name).toBe(
      'Dr. Efua Mensah'
    )
  })

  it('a doctor with no number gets null: never an empty text, never the word "null"', () => {
    for (const none of [null, '', '   ']) {
      const { registrationNumber } = prescriberOf(row({ prescriberRegistrationNumber: none }))
      expect(registrationNumber).toBeNull()
    }
  })

  it('trims the number it prints', () => {
    expect(
      prescriberOf(row({ prescriberRegistrationNumber: '  MDC/12345 ' })).registrationNumber
    ).toBe('MDC/12345')
  })

  it('a stage whose author is gone has no prescriber name and no number, not a made-up one', () => {
    expect(
      prescriberOf({
        prescriberName: null,
        prescriberRegistrationNumber: null,
        createdByName: null,
        createdByRoleId: null,
      })
    ).toEqual({ name: null, registrationNumber: null })
  })

  it('a blank specialist name falls back to the login name', () => {
    expect(prescriberOf(row({ prescriberName: '  ', createdByName: 'Kojo Asante' })).name).toBe(
      'Dr. Kojo Asante'
    )
  })

  it('answers exactly the two keys, so nothing else of the specialist can ride along', () => {
    expect(Object.keys(prescriberOf(row())).sort()).toEqual(['name', 'registrationNumber'])
  })
})

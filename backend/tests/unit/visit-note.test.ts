/**
 * Task 8.8 (P2-29): the lines the server appends to a visit's notes.
 *
 * They used to carry a raw ISO string, which the Description box printed as it was:
 * `[checked_in 2026-11-10T18:42:07.123Z]: Checked in without payment — follow-up, covered`. A note is
 * now one sentence a person reads: `Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)`.
 * Old notes keep the old text (nothing is rewritten).
 */
import { describe, expect, it } from 'vitest'
import { noteAuthor, visitNoteLine } from '../../src/lib/visit-note'
import { inServerZone } from './_server-zone'

const AT = new Date('2026-11-10T18:42:07.123Z')

describe('visitNoteLine', () => {
  it('reads label: text (name, stamp) and holds no ISO string', async () => {
    const line = visitNoteLine({
      label: 'Checked in without payment',
      text: 'follow-up, covered',
      by: 'Sarah',
      at: AT,
    })

    expect(line).toBe('Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)')
    // No ISO date, no seconds, no square-bracket tag, no zone letter.
    expect(line).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(line).not.toMatch(/T\d{2}:\d{2}/)
    expect(line).not.toMatch(/[[\]]/)
    expect(line).not.toContain(':07')
    // …whatever zone the server runs in: the stamp is the clinic's clock.
    expect(
      await inServerZone('Etc/GMT+12', () =>
        visitNoteLine({ label: 'No-show', text: 'called', by: 'Sarah', at: AT })
      )
    ).toBe('No-show: called (Sarah, 10 Nov 18:42)')
    expect(
      await inServerZone('Etc/GMT-14', () =>
        visitNoteLine({ label: 'No-show', text: 'called', by: 'Sarah', at: AT })
      )
    ).toBe('No-show: called (Sarah, 10 Nov 18:42)')
  })

  it('writes a night-time stamp as 00:05, never 24:05', () => {
    const line = visitNoteLine({
      label: 'Cancelled',
      text: 'patient called',
      by: 'Kofi',
      at: new Date('2026-11-11T00:05:00Z'),
    })

    expect(line).toBe('Cancelled: patient called (Kofi, 11 Nov 00:05)')
    expect(line).not.toContain('24:')
  })
})

describe('noteAuthor', () => {
  it('is the first name of whoever wrote the note, titles skipped', () => {
    expect(noteAuthor('Sarah Mensah')).toBe('Sarah')
    expect(noteAuthor('Dr. Ama Boateng')).toBe('Ama')
  })

  it('a login with no name is "Staff", never the greeting\'s "Valued Patient"', () => {
    expect(noteAuthor('')).toBe('Staff')
    expect(noteAuthor('   ')).toBe('Staff')
    expect(noteAuthor(null)).toBe('Staff')
    expect(noteAuthor(undefined)).toBe('Staff')
  })
})

/**
 * Task 8.8 (P2-29): the lines the server appends to a visit's notes.
 *
 * They used to carry a raw ISO string, which the Description box printed as it was:
 * `[checked_in 2026-11-10T18:42:07.123Z]: Checked in without payment — follow-up, covered`. A note is
 * now one sentence a person reads: `Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)`.
 * Old notes keep the old text (nothing is rewritten).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appendVisitNote, noteAuthor, visitNoteLine } from '../../src/lib/visit-note'
import { inServerZone } from './_server-zone'
import { BACKEND_SRC, codeLines } from './_source-scan'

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

/**
 * Task 8.22-G (G-1, P2-237): a line the server adds to a visit's notes goes on a line of its own.
 *
 * Seen live: Appointment Details → Description read "Guide visit: doctor first Checked in without payment: …",
 * the booking note and the check-in line run together. `appendVisitNote` is the one place a line is joined to
 * what the visit already says (the check-in, the no-show and the cancel all call it).
 */
describe('appendVisitNote', () => {
  const LINE = 'Checked in without payment: follow-up, covered (Sarah, 10 Nov 18:42)'

  it('starts the notes with the line when the visit has none, with no leading break', () => {
    expect(appendVisitNote(null, LINE)).toBe(LINE)
    expect(appendVisitNote(undefined, LINE)).toBe(LINE)
    expect(appendVisitNote('', LINE)).toBe(LINE)
  })

  it('treats notes that are only spaces or breaks as empty', () => {
    expect(appendVisitNote('   ', LINE)).toBe(LINE)
    expect(appendVisitNote('\n\n', LINE)).toBe(LINE)
  })

  it('puts the line after what is there, behind a line break and not a space', () => {
    const joined = appendVisitNote('Guide visit: doctor first', LINE)

    expect(joined).toBe(`Guide visit: doctor first\n${LINE}`)
    expect(joined).not.toContain('first Checked')
    expect(joined.split('\n')).toEqual(['Guide visit: doctor first', LINE])
  })

  it('writes two lines with two breaks, oldest first', () => {
    const noShow = 'No-show: no answer (Sarah, 10 Nov 18:50)'
    const joined = appendVisitNote(appendVisitNote('Booked by phone', LINE), noShow)

    expect(joined.split('\n')).toEqual(['Booked by phone', LINE, noShow])
  })

  it('does not leave a blank line when the notes already end in a break or spaces', () => {
    expect(appendVisitNote('Booked by phone\n', LINE)).toBe(`Booked by phone\n${LINE}`)
    expect(appendVisitNote('Booked by phone  \n\n', LINE)).toBe(`Booked by phone\n${LINE}`)
  })

  it('keeps the notes that are there exactly as they were, apart from the end', () => {
    const typed = '  First line\n\nthird line, after a gap'

    expect(appendVisitNote(typed, LINE)).toBe(`${typed}\n${LINE}`)
  })
})

/**
 * The two writers of a line into `appointments.notes` (the check-in, and the status transitions that take a
 * note: no-show, cancel) call the helper; a join done by hand, with a space or a break of its own, is how the
 * lines ran together. The check-in's own pin (`tests/integration/appointment-check-in.test.ts`) needs the
 * database, so this one reads the source: it fails with the line, whichever way the join is written.
 */
describe('the writers of a visit note join through appendVisitNote', () => {
  /** The code lines of `source` (comments left out) that set `updates.notes` without the helper. */
  const handJoined = (source: string) =>
    codeLines(source)
      .filter((l) => /\bupdates\.notes\s*=/.test(l.text) && !/=\s*appendVisitNote\(/.test(l.text))
      .map((l) => `${l.line}: ${l.text.trim()}`)

  it('the scan can see a join done by hand (so it cannot go blind)', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of source text that holds a placeholder
    const spaceJoin = 'updates.notes = `${appt.notes} ${line}`'
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of source text that holds a placeholder
    const inlineBreakJoin = 'updates.notes = appt.notes ? `${appt.notes}\\n${line}` : line'
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a sample of source text that holds a placeholder
    const commentedOut = '// updates.notes = `${appt.notes} ${line}`'

    expect(handJoined(spaceJoin)).toHaveLength(1)
    expect(handJoined(inlineBreakJoin)).toHaveLength(1)
    expect(handJoined('updates.notes = appendVisitNote(appt.notes, line)')).toEqual([])
    // A comment is not a write.
    expect(handJoined(commentedOut)).toEqual([])
  })

  it.each([
    'lib/appointment-checkin.ts',
    'routes/appointment-workflow.ts',
  ])('%s sets updates.notes only through appendVisitNote', (file) => {
    const source = readFileSync(join(BACKEND_SRC, file), 'utf8')

    expect(handJoined(source)).toEqual([])
    // …and does set it (a rename of the field must not leave the scan with nothing to look at).
    expect(
      codeLines(source).filter((l) => /\bupdates\.notes\s*=\s*appendVisitNote\(/.test(l.text))
    ).toHaveLength(1)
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

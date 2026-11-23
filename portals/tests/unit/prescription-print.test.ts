/**
 * Task 8.16 (P2-18) — the PRINTED prescription, as a pharmacy reads it.
 *
 * `generatePrescriptionReceipt` writes an HTML document into a window. It is handed a stand-in window
 * here, and the document it wrote is read back as text (the method of receipt-print.test.ts).
 *
 * What the paper carries: the clinic block (name, address and phone from Clinic Info), the date the
 * prescription was written ("10 Nov 2026", its OWN date, not the print time), the patient (name, age,
 * printed ID), each drug with dose, frequency, duration and quantity, "Prescribed by: Dr. X", the
 * doctor's registration number (or a blank line to write it by hand), a signature / stamp line, and no
 * "Powered by". Nothing a person typed can break out of the page.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generatePrescriptionReceipt } from '@/shared/utils/prescription-print'
import { readPortalSource, withoutComments } from './_source-scan'

type Data = Parameters<typeof generatePrescriptionReceipt>[0]

const base: Data = {
  patientName: 'Ama Mensah',
  patientAge: 10,
  patientId: 'DD-0001',
  prescribedBy: 'Dr. Efua Mensah',
  registrationNumber: 'MDC/12345',
  drugs: [
    {
      medication: 'Amoxicillin 500mg',
      dosage: '500mg',
      frequency: 'TDS',
      duration: '5',
      quantity: 21,
    },
  ],
  notes: null,
  clinicName: 'Denel Dental Clinic',
  clinicPhone: '0302 000 000',
  clinicAddress: '12 Oxford St, Accra',
  writtenAt: '2026-11-10T09:05:33Z',
}

/** Print `data` into a stand-in window and return the document it wrote. */
function printed(over: Partial<Data> = {}, autoPrint = false): string {
  let html = ''
  const win = {
    document: { open: vi.fn(), write: (s: string) => (html += s), close: vi.fn() },
  } as unknown as Window
  generatePrescriptionReceipt({ ...base, ...over }, autoPrint, win)
  return html
}

/** What a reader sees: styles, scripts and tags out, spaces collapsed. Entities stay as they are. */
const readable = (html: string) =>
  html
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('each drug', () => {
  it("prints each drug's quantity", () => {
    const text = readable(
      printed({
        drugs: [
          // Typed by hand, not in the inventory: its quantity is still the doctor's instruction.
          { medication: 'Amoxicillin 500mg', dosage: '500mg', frequency: 'TDS', quantity: 21 },
          { medication: 'Paracetamol 500mg', quantity: 12 },
        ],
      })
    )

    expect(text).toContain('Amoxicillin 500mg')
    expect(text).toMatch(/Amoxicillin 500mg.*Quantity: 21.*Paracetamol 500mg.*Quantity: 12/)
    // A number and nothing else: no unit text the system could not know.
    expect(text).not.toMatch(/Quantity: \d+\s*(?:tabs|tablets|pcs|units|caps)/i)
  })

  it('prints the dose, frequency and duration beside the quantity', () => {
    const text = readable(printed())

    expect(text).toContain('Dosage: 500mg')
    expect(text).toContain('Frequency: TDS')
    // A bare number of days says days.
    expect(text).toContain('Duration: 5 days')
    expect(text).toContain('Quantity: 21')
  })

  it('leaves out what a drug does not have, and says nothing of a quantity that was never given', () => {
    const text = readable(printed({ drugs: [{ medication: 'Chlorhexidine rinse' }] }))

    expect(text).toContain('Chlorhexidine rinse')
    expect(text).not.toMatch(/Dosage:|Frequency:|Duration:|Quantity:/)
    expect(text).not.toMatch(/\bnull\b|undefined|NaN/)
  })

  // Fix round 1 (review M3): a drug is free-form JSON, and a value from an import or an API client may be a
  // number. `.trim()` on it threw INSIDE the document build, after the window was open: a blank popup.
  it('prints a drug whose fields are numbers or other non-text, instead of throwing in an open window', () => {
    const drug = {
      medication: 12345,
      dosage: 500,
      frequency: 2,
      duration: 5,
      quantity: 21,
      notes: 42,
    } as unknown as Data['drugs'][number]

    let text = ''
    expect(() => {
      text = readable(printed({ drugs: [drug], notes: 7 as unknown as string }))
    }).not.toThrow()

    expect(text).toContain('12345')
    expect(text).toContain('Dosage: 500')
    expect(text).toContain('Frequency: 2')
    expect(text).toContain('Duration: 5 days')
    expect(text).toContain('Quantity: 21')
    expect(text).toContain('Notes: 42')
    // The prescription's own general notes, numeric as well.
    expect(text).toMatch(/Notes: 7/)
  })

  it('prints the drugs that are drugs when the list holds a null, and says none when it is no list', () => {
    const withNull = readable(
      printed({
        drugs: [null, { medication: 'Rinse', quantity: 2 }, 'x'] as unknown as Data['drugs'],
      })
    )
    expect(withNull).toContain('1. Rinse')
    expect(withNull).toContain('Quantity: 2')
    expect(withNull).not.toContain('No prescriptions listed.')

    const noList = readable(printed({ drugs: undefined as unknown as Data['drugs'] }))
    expect(noList).toContain('No prescriptions listed.')
  })

  it('reads a numeric duration of 1 as "1 day", and leaves out a duration or note of nothing', () => {
    const text = readable(
      printed({
        drugs: [
          { medication: 'Rinse', duration: 1 as unknown as string },
          {
            medication: 'Gel',
            duration: null as unknown as string,
            notes: false as unknown as string,
          },
        ],
      })
    )

    expect(text).toContain('Duration: 1 day')
    expect(text).not.toContain('1 days')
    // `null` and `false` are not text: no "Duration: null", no "Notes: false".
    expect(text).not.toMatch(/\bnull\b|\bfalse\b|undefined|NaN/)
  })

  it('keeps a duration that is words as the doctor wrote it', () => {
    const text = readable(
      printed({ drugs: [{ medication: 'Mouthwash', duration: 'until finished' }] })
    )

    expect(text).toContain('Duration: until finished')
    expect(text).not.toContain('until finished days')
  })

  it("prints a drug's own notes, and the prescription's general notes", () => {
    const text = readable(
      printed({
        drugs: [{ medication: 'Ibuprofen 400mg', notes: 'After food' }],
        notes: 'Return in a week',
      })
    )

    expect(text).toContain('Notes: After food')
    expect(text).toContain('Return in a week')
  })

  it('says so when the prescription lists no drug', () => {
    expect(readable(printed({ drugs: [] }))).toContain('No prescriptions listed.')
  })

  it('has the borders the drug list was written to have: a class, not a React className', () => {
    const html = printed()

    expect(html).toContain('class="drug-list"')
    expect(html).not.toContain('className')
  })
})

describe('the patient', () => {
  it('prints age and patient ID', () => {
    const text = readable(printed())

    expect(text).toContain('Patient: Ama Mensah')
    expect(text).toContain('Age: 10 years')
    expect(text).toContain('Patient ID: DD-0001')
  })

  it('writes an age the way a pharmacist reads it: one year, and a baby under one', () => {
    expect(readable(printed({ patientAge: 1 }))).toContain('Age: 1 year')
    expect(readable(printed({ patientAge: 1 }))).not.toContain('1 years')
    expect(readable(printed({ patientAge: 0 }))).toContain('Age: under 1 year')
  })

  it('leaves the age and the ID out when they are not known, rather than printing a blank or "null"', () => {
    const text = readable(printed({ patientAge: null, patientId: null }))

    expect(text).toContain('Patient: Ama Mensah')
    expect(text).not.toMatch(/Age:|Patient ID:/)
    expect(text).not.toMatch(/\bnull\b|undefined|NaN/)
  })
})

describe('the prescriber', () => {
  it('prints "Prescribed by" with the doctor who wrote it', () => {
    expect(readable(printed())).toContain('Prescribed by: Dr. Efua Mensah')
  })

  it('prints the registration number, or a blank line when none', () => {
    expect(readable(printed())).toContain('Reg. No.: MDC/12345')

    for (const none of [null, undefined, '', '   ']) {
      const html = printed({ registrationNumber: none })
      const text = readable(html)
      // The label stays, with a line to write the number on by hand: never omitted, never "null".
      expect(text).toMatch(/Reg\. No\.: _{8,}/)
      expect(html).not.toMatch(/\bnull\b|undefined/)
    }
  })

  it('keeps a blank line for the prescriber too when the author is not known', () => {
    const text = readable(printed({ prescribedBy: null }))

    expect(text).toMatch(/Prescribed by: _{8,}/)
    expect(text).not.toMatch(/\bnull\b/)
  })

  it('has a signature line and no "Powered by"', () => {
    const html = printed()

    expect(readable(html)).toMatch(/Signature \/ stamp: _{8,}/)
    expect(html).not.toMatch(/powered by/i)
  })
})

describe('the date', () => {
  it('the date reads 10 Nov 2026, no seconds', () => {
    const html = printed({ writtenAt: '2026-11-10T09:05:33Z' })
    const text = readable(html)

    expect(text).toContain('Date: 10 Nov 2026')
    // No time of day at all, seconds included, and no raw ISO text.
    expect(text).not.toMatch(/\d{1,2}:\d{2}/)
    expect(html).not.toContain('2026-11-10')
  })

  it('is the prescription’s own date, not the moment it is printed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2031-03-04T12:00:00Z'))

    const text = readable(printed({ writtenAt: '2026-11-10T09:05:33Z' }))

    expect(text).toContain('Date: 10 Nov 2026')
    expect(text).not.toContain('2031')
  })

  it('is the clinic’s day, whatever the browser’s zone: a stage written at 23:30 UTC is that day in Accra', () => {
    expect(readable(printed({ writtenAt: '2026-11-10T23:30:00Z' }))).toContain('Date: 10 Nov 2026')
  })

  it('leaves a line to write the date on when the prescription carries none, never today’s date', () => {
    for (const none of ['', 'not a date']) {
      const text = readable(printed({ writtenAt: none }))

      expect(text).toMatch(/Date: _{8,}/)
      expect(text).not.toMatch(/Invalid|NaN/)
    }
  })
})

describe('the clinic block', () => {
  it('address and phone come from Clinic Info; an empty one leaves its line out', () => {
    const full = printed()
    expect(full).toContain('class="clinic-name">Denel Dental Clinic<')
    expect(full).toContain('class="clinic-phone">0302 000 000<')
    expect(full).toContain('class="clinic-address">12 Oxford St, Accra<')

    for (const none of [null, undefined, '', '   ']) {
      const html = printed({ clinicPhone: none, clinicAddress: none })
      // The lines (the markup), not the words in the stylesheet.
      expect(html).not.toContain('class="clinic-phone"')
      expect(html).not.toContain('class="clinic-address"')
      expect(html).not.toMatch(/\bnull\b|undefined/)
    }
    // One empty, one not: only the empty one goes.
    const phoneOnly = printed({ clinicAddress: '' })
    expect(phoneOnly).toContain('class="clinic-phone"')
    expect(phoneOnly).not.toContain('class="clinic-address"')
  })
})

describe('what a person typed', () => {
  const ATTACK = '<script>alert(1)</script>'
  const BREAKOUT = '"><img src=x onerror=alert(2)>'

  it('typed text is escaped', () => {
    const html = printed({
      patientName: `Ama ${ATTACK}`,
      patientId: `DD-${BREAKOUT}`,
      prescribedBy: `Dr. ${ATTACK}`,
      registrationNumber: `MDC/${BREAKOUT}`,
      drugs: [
        {
          medication: `Amox ${ATTACK}`,
          dosage: `500mg ${BREAKOUT}`,
          frequency: `TDS ${ATTACK}`,
          duration: `5 ${BREAKOUT}`,
          notes: `After food ${ATTACK}`,
        },
      ],
      notes: `General ${ATTACK}`,
      clinicName: `Clinic ${ATTACK}`,
      clinicPhone: `0302 ${BREAKOUT}`,
      clinicAddress: `Street ${ATTACK}`,
    })

    // Nothing typed became markup: no script, and the only image is the clinic's own logo.
    expect(html).not.toContain('<script>alert(1)')
    expect(html).not.toContain('<img src=x')
    expect(html.match(/<img\b/g)).toHaveLength(1)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(2)&gt;')
    // A document with no print script (autoPrint off) holds no <script> at all.
    expect(html).not.toMatch(/<script/i)
  })

  it('escapes the title of the window too', () => {
    const html = printed({ patientName: '</title><script>alert(3)</script>' })

    expect(html).toContain(
      '<title>Prescription - &lt;/title&gt;&lt;script&gt;alert(3)&lt;/script&gt;</title>'
    )
    expect(html).not.toMatch(/<script/i)
  })

  it('keeps an apostrophe and an ampersand readable', () => {
    const text = readable(printed({ patientName: "Ama O'Neil & Sons" }))

    // The entity is what the browser turns back into the character.
    expect(text).toContain('Patient: Ama O&#39;Neil &amp; Sons')
  })
})

describe('the window', () => {
  it('prints into the window it is given, and does not open another', () => {
    const open = vi.spyOn(window, 'open')

    printed()

    expect(open).not.toHaveBeenCalled()
  })

  it('opens its own window when none is given, and writes the document there', () => {
    let html = ''
    const win = {
      document: { open: vi.fn(), write: (s: string) => (html += s), close: vi.fn() },
    } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(win)

    generatePrescriptionReceipt(base, false)

    expect(open).toHaveBeenCalledTimes(1)
    expect(readable(html)).toContain('Reg. No.: MDC/12345')
    expect(win.document.close).toHaveBeenCalled()
  })

  it('does nothing, and does not throw, when the browser blocks the window', () => {
    vi.spyOn(window, 'open').mockReturnValue(null)

    expect(() => generatePrescriptionReceipt(base, false)).not.toThrow()
  })

  it('asks the browser to print only when told to', () => {
    expect(printed({}, true)).toContain('window.print()')
    expect(printed({}, false)).not.toContain('window.print()')
  })
})

describe('the source', () => {
  const PRINT = 'shared/utils/prescription-print.ts'
  const SHEET = 'features/clinical/components/clinical-prescription-sheet.tsx'

  it.each([
    PRINT,
    SHEET,
  ])('%s builds no date from toLocale…String and reads no VITE_CLINIC_* variable', (file) => {
    const code = withoutComments(readPortalSource(file))

    expect(code).not.toMatch(/toLocale(?:Date|Time)?String/)
    expect(code).not.toMatch(/VITE_CLINIC_|import\.meta\.env/)
  })

  it('the print takes escapeHtml from the receipt helpers and keeps no copy of its own', () => {
    const code = withoutComments(readPortalSource(PRINT))

    expect(code).toContain("from '@/shared/utils/receipt-display'")
    expect(code).not.toMatch(/function escapeHtml/)
  })

  it('the print has no "Powered by" and no React className in its markup', () => {
    const code = withoutComments(readPortalSource(PRINT))

    expect(code).not.toMatch(/powered by/i)
    expect(code).not.toContain('className')
  })
})

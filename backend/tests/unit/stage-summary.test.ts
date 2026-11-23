/**
 * Task 8.15 — the one line "Recent Medical Records" shows for a case stage. DB-free.
 */
import { describe, expect, it } from 'vitest'
import { stageSummaryText } from '../../src/lib/stage-summary'

describe('stageSummaryText', () => {
  it('reads the first complaint as it was named when it was picked', () => {
    const data = {
      items: [
        { id: '1', name: 'toothache', displayName: 'Toothache' },
        { id: '2', name: 'swelling', displayName: null },
      ],
    }
    expect(stageSummaryText('presenting_complaint', data)).toBe('Toothache')
    expect(
      stageSummaryText('presenting_complaint', { items: [{ id: '2', name: 'swelling' }] })
    ).toBe('swelling')
  })

  it('reads the first coded diagnosis with its title', () => {
    const data = {
      icd10Codes: [
        { code: 'K02.1', title: 'Caries of dentine' },
        { code: 'K05', title: 'Gingivitis' },
      ],
    }
    expect(stageSummaryText('diagnosis', data)).toBe('K02.1 — Caries of dentine')
    expect(stageSummaryText('diagnosis', { icd10Codes: [{ code: 'K02.1' }] })).toBe('K02.1')
  })

  it('reads the older single-field forms and a prescription’s first medicine', () => {
    expect(stageSummaryText('patient_concern', { chiefComplaint: ' Pain on chewing ' })).toBe(
      'Pain on chewing'
    )
    expect(
      stageSummaryText('prescription', { medications: [{ medication: 'Amoxicillin 500 mg' }] })
    ).toBe('Amoxicillin 500 mg')
  })

  it('falls back to the start of the notes, and to nothing', () => {
    expect(stageSummaryText('review', { subType: 'general', notes: 'Healing well.' })).toBe(
      'Healing well.'
    )
    const long = 'x'.repeat(300)
    const cut = stageSummaryText('review', { notes: long }) as string
    expect(cut.length).toBeLessThan(130)
    expect(cut.endsWith('…')).toBe(true)
    expect(stageSummaryText('review', {})).toBeNull()
    expect(stageSummaryText('review', null)).toBeNull()
    expect(stageSummaryText('review', 'text')).toBeNull()
  })
})

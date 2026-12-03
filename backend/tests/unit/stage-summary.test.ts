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

// Task 8.22-F (P2-234): an Examination stage read only "Examination" on the doctor's Overview while the
// other stages carried a line ("Diagnosis · K02.1 — Caries of dentine"). The portal's form saves it as one
// of two things (`data.subType`): a dental chart (`conditions`, each with a `label`, `teeth` as FDI text, and
// `chartNotes`) or general findings (the `examTypeName` picked, `images`, and `diagnosisNotes`), and neither
// keeps its words under a key the line already read.
describe('stageSummaryText for an examination stage', () => {
  const chart = (conditions: unknown, extra: Record<string, unknown> = {}) => ({
    subType: 'chart',
    notation: 'fdi',
    conditions,
    ...extra,
  })
  const caries = { type: 'caries', label: 'Caries / Decay', color: '#ef4444', teeth: ['46'] }
  const filled = { type: 'filled', label: 'Filled', color: '#3b82f6', teeth: ['47'] }

  it('a dental chart says which conditions are marked, once each, without tooth numbers', () => {
    expect(stageSummaryText('examination', chart([caries, filled]))).toBe('Caries / Decay, Filled')
    // The same condition on two teeth is one condition; the numbers are the clinic's notation to show.
    expect(
      stageSummaryText('examination', chart([caries, { ...caries, teeth: ['36', '37'] }, filled]))
    ).toBe('Caries / Decay, Filled')
    const line = stageSummaryText('examination', chart([caries, filled])) as string
    expect(line).not.toMatch(/\d/)
  })

  it('a chart with many conditions names the first three and counts the rest', () => {
    const crown = { type: 'crown', label: 'Crown', teeth: ['11'] }
    const missing = { type: 'missing', label: 'Missing', teeth: ['18'] }
    const bridge = { type: 'bridge', label: 'Bridge', teeth: ['21'] }
    expect(stageSummaryText('examination', chart([caries, filled, crown]))).toBe(
      'Caries / Decay, Filled, Crown'
    )
    expect(stageSummaryText('examination', chart([caries, filled, crown, missing, bridge]))).toBe(
      'Caries / Decay, Filled, Crown +2 more'
    )
  })

  it('a condition with no label is named by its type, and a junk entry is skipped, never thrown on', () => {
    expect(
      stageSummaryText('examination', chart([{ type: 'root_canal', teeth: ['26'] }, null, 'x', 7]))
    ).toBe('root_canal')
  })

  it('general findings say the examination type and what the doctor wrote about it', () => {
    expect(
      stageSummaryText('examination', {
        subType: 'diagnosis',
        examTypeName: 'Intra-oral',
        diagnosisNotes: ' Gingival swelling UR ',
      })
    ).toBe('Intra-oral — Gingival swelling UR')
    expect(
      stageSummaryText('examination', { subType: 'diagnosis', examTypeName: 'Extra-oral' })
    ).toBe('Extra-oral')
    expect(
      stageSummaryText('examination', { subType: 'diagnosis', diagnosisNotes: 'Mild halitosis.' })
    ).toBe('Mild halitosis.')
  })

  it('a chart with no condition marked says what its own notes say', () => {
    expect(
      stageSummaryText(
        'examination',
        chart([], { chartNotes: 'Full mouth reviewed, nothing to mark' })
      )
    ).toBe('Full mouth reviewed, nothing to mark')
  })

  it('long notes are cut as every other stage’s are', () => {
    const cut = stageSummaryText('examination', {
      subType: 'diagnosis',
      examTypeName: 'Intra-oral',
      diagnosisNotes: 'x'.repeat(300),
    }) as string
    expect(cut.startsWith('Intra-oral — xxx')).toBe(true)
    expect(cut.endsWith('…')).toBe(true)
    expect(cut.length).toBeLessThan(150)
  })

  it('long notes with no examination type are cut the same way, on general findings and on a chart', () => {
    const general = stageSummaryText('examination', {
      subType: 'diagnosis',
      diagnosisNotes: 'x'.repeat(300),
    }) as string
    expect(general.startsWith('xxx')).toBe(true)
    expect(general.endsWith('…')).toBe(true)
    expect(general.length).toBeLessThan(150)

    const onAChart = stageSummaryText(
      'examination',
      chart([], { chartNotes: 'y'.repeat(300) })
    ) as string
    expect(onAChart.startsWith('yyy')).toBe(true)
    expect(onAChart.endsWith('…')).toBe(true)
    expect(onAChart.length).toBeLessThan(150)
  })

  it('images alone are counted, and never read: a photo is a data address, not words', () => {
    const photo = { name: 'xray.png', dataUrl: 'data:image/png;base64,AAAA' }
    expect(stageSummaryText('examination', { subType: 'diagnosis', images: [photo] })).toBe(
      '1 image'
    )
    const two = stageSummaryText('examination', {
      subType: 'diagnosis',
      images: [photo, photo],
    }) as string
    expect(two).toBe('2 images')
    expect(two).not.toContain('base64')
  })

  it('an examination with no findings says nothing: the card shows the stage’s name alone', () => {
    expect(stageSummaryText('examination', { subType: 'diagnosis' })).toBeNull()
    expect(stageSummaryText('examination', { subType: 'diagnosis', images: [] })).toBeNull()
    expect(stageSummaryText('examination', chart([]))).toBeNull()
    expect(stageSummaryText('examination', chart([null]))).toBeNull()
    expect(
      stageSummaryText('examination', { subType: 'diagnosis', diagnosisNotes: '   ' })
    ).toBeNull()
    expect(stageSummaryText('examination', {})).toBeNull()
    expect(stageSummaryText('examination', null)).toBeNull()
  })

  it('leaves the other stage types as they were: a chart shape on a review reads as before', () => {
    expect(stageSummaryText('review', chart([caries]))).toBeNull()
  })
})

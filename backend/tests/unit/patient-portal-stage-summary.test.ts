/**
 * Task 8.14 (P2-10): the patient app's one-line summary of a case stage names the teeth of a dental
 * chart in FDI, whichever way the chart was saved.
 *
 * The case dental chart stores FDI and marks the row `notation: 'fdi'` from Task 8.14 on. A chart
 * saved before has no marker and holds Universal numbers (`['30']` is FDI 46); the summary printed
 * them raw, so a patient was told "(30)" about a tooth the clinic calls 46. The summary is what
 * `GET /api/patient-portal/cases` sends to a patient: it names the same things as before, only the
 * teeth change, and no field is added.
 *
 * DB-free: `summarizeStage` is a pure function of a stage's type and data.
 */
import { describe, expect, it } from 'vitest'
import { summarizeStage } from '../../src/routes/patient-portal'

const CARIES = { type: 'caries', label: 'Caries / Decay', color: '#ef4444' }
const CROWN = { type: 'crown', label: 'Crown', color: '#f59e0b' }

describe('the patient-app summary of a dental chart', () => {
  it('the patient-app summary shows FDI for a v1 chart and for a marked one', () => {
    // Saved before Task 8.14: no marker, Universal numbers.
    const v1 = { subType: 'chart', conditions: [{ ...CARIES, teeth: ['30', '8'] }] }
    expect(summarizeStage('examination', v1)).toBe('Caries / Decay (46, 11)')

    // Saved from then on: FDI as stored, and the marker says so.
    const marked = {
      subType: 'chart',
      notation: 'fdi',
      conditions: [{ ...CARIES, teeth: ['46', '11'] }],
    }
    expect(summarizeStage('examination', marked)).toBe('Caries / Decay (46, 11)')
  })

  it('the marker decides: the same numbers are other teeth with and without it', () => {
    const teeth = ['11', '31']
    const unmarked = { subType: 'chart', conditions: [{ ...CARIES, teeth }] }
    const marked = { subType: 'chart', notation: 'fdi', conditions: [{ ...CARIES, teeth }] }

    expect(summarizeStage('examination', unmarked)).toBe('Caries / Decay (23, 47)')
    expect(summarizeStage('examination', marked)).toBe('Caries / Decay (11, 31)')
  })

  it('joins the conditions as before, each with its own teeth', () => {
    const chart = {
      subType: 'chart',
      notation: 'fdi',
      conditions: [
        { ...CARIES, teeth: ['16', '26'] },
        { ...CROWN, teeth: ['46'] },
      ],
    }
    expect(summarizeStage('examination', chart)).toBe('Caries / Decay (16, 26) · Crown (46)')
  })

  it('names a condition with no teeth, or only values that are no tooth, without brackets', () => {
    const chart = {
      subType: 'chart',
      conditions: [
        { ...CARIES, teeth: [] },
        { ...CROWN, teeth: ['99', 'x'] },
        { type: 'implant', teeth: ['30'] },
        { label: 'No tooth list' },
      ],
    }
    expect(summarizeStage('examination', chart)).toBe(
      'Caries / Decay · Crown · implant (46) · No tooth list'
    )
  })

  it('still answers for a stage whose conditions are not a list, or with no data', () => {
    expect(summarizeStage('examination', { subType: 'chart', conditions: 'caries' })).toBeNull()
    expect(summarizeStage('examination', { examTypeName: 'X-ray review', images: [1, 2] })).toBe(
      'X-ray review · 2 images'
    )
    expect(summarizeStage('examination', null)).toBeNull()
  })

  it('does not read a chart marker on other stage types', () => {
    expect(summarizeStage('diagnosis', { diagnosis: 'Pulpitis', notation: 'fdi' })).toBe('Pulpitis')
  })
})

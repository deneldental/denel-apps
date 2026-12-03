/**
 * Task 8.22-E-7 (P2-225) — the label a completed activity is stored with: who it was for and what it was.
 */
import { describe, expect, it } from 'vitest'
import { completionLabel } from '@/features/dashboard/completion-label'

describe('completionLabel', () => {
  it('joins the patient and the job', () => {
    expect(completionLabel('Akosua Boateng', 'LC-000002 · Zirconia crown → Dispatched')).toBe(
      'Akosua Boateng — LC-000002 · Zirconia crown → Dispatched'
    )
  })

  it('is the one that is known when the other is not', () => {
    expect(completionLabel('Akosua Boateng', null)).toBe('Akosua Boateng')
    expect(completionLabel(undefined, 'Review the X-rays')).toBe('Review the X-rays')
    expect(completionLabel('  ', 'Review the X-rays')).toBe('Review the X-rays')
  })

  it('does not say the same thing twice (a reminder whose title is all there is)', () => {
    expect(completionLabel('Call the lab', 'Call the lab')).toBe('Call the lab')
  })

  it('is nothing when there is nothing to say, so no empty label is stored', () => {
    expect(completionLabel(null, null)).toBeUndefined()
    expect(completionLabel('', '   ')).toBeUndefined()
  })

  it('trims what it is given', () => {
    expect(completionLabel('  Ama Mensah ', ' Six-month check-up ')).toBe(
      'Ama Mensah — Six-month check-up'
    )
  })
})

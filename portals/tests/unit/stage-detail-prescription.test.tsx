/**
 * Task 8.16 (P2-18) — a prescription stage's card on the case page lists its drugs.
 *
 * The prescription form saves `data.medications` (each drug `{ medication, dosage, frequency, duration,
 * quantity, inventoryItemId }`), but the card read `data.Prescriptions` and `drug.Prescription` (a
 * find-and-replace of "Medication" that renamed the keys the reader looks for), so the card of a stage
 * the form had just saved showed an empty "Prescription" with a dash. It now reads the saved shape, and
 * still reads the two older shapes a stage may carry.
 *
 * The view is real. The chart library and the clinical preferences it reads are stubs.
 */
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-odontogram', () => ({ Odontogram: () => null }))
vi.mock('@/features/clinical/use-clinical-preferences', () => ({
  useToothNotation: () => ({
    notation: 'fdi',
    notationLabel: 'FDI',
    toothLabel: (tooth: unknown) => String(tooth),
  }),
}))

import type { CaseStage } from '@/features/patient-cases/components/case-detail-sheet'
import { StageDataView } from '@/features/patient-cases/components/stage-detail-sheet'

const stage = (data: Record<string, unknown>): CaseStage => ({
  id: 'stage-1',
  caseId: 'case-1',
  stageType: 'prescription',
  visitDate: '2026-11-10',
  planItemId: null,
  createdAt: '2026-11-10T09:05:00.000Z',
  createdBy: { id: 'u-1', name: 'Dr Mensah' },
  data,
})

/** The card of the drug named `name`. */
const cardOf = (name: string) => screen.getByText(name).closest('div.rounded-md') as HTMLElement

describe('a new prescription stage’s card', () => {
  it("a new prescription stage's card lists its drugs", () => {
    render(
      <StageDataView
        stage={stage({
          medications: [
            {
              medication: 'Amoxicillin 500mg',
              inventoryItemId: null,
              dosage: '500mg',
              frequency: 'TDS',
              duration: '5',
              quantity: 21,
            },
            { medication: 'Paracetamol 500mg', inventoryItemId: 'item-1', quantity: 12 },
          ],
          notes: 'After food',
        })}
      />
    )

    // Both drugs, by name, not "Drug 1" and a dash.
    const first = within(cardOf('Amoxicillin 500mg'))
    expect(first.getByText('500mg')).toBeInTheDocument()
    expect(first.getByText('TDS')).toBeInTheDocument()
    // The length of the course is in days, as the dialog and the printed paper say it (Task 8.22-F, P2-231).
    expect(first.getByText('5 days')).toBeInTheDocument()
    expect(first.queryByText('5')).toBeNull()
    expect(screen.getByText('Paracetamol 500mg')).toBeInTheDocument()
    expect(screen.queryByText('Drug 1')).toBeNull()
    expect(screen.getByText('After food')).toBeInTheDocument()
  })

  it('says how much to dispense for every drug: the quantity of a free-text drug as well as an inventory one', () => {
    render(
      <StageDataView
        stage={stage({
          medications: [
            { medication: 'Amoxicillin 500mg', inventoryItemId: null, quantity: 21 },
            { medication: 'Paracetamol 500mg', inventoryItemId: 'item-1', quantity: 12 },
          ],
        })}
      />
    )

    expect(within(cardOf('Amoxicillin 500mg')).getByText('Free text · qty 21')).toBeInTheDocument()
    expect(within(cardOf('Paracetamol 500mg')).getByText('Inventory · qty 12')).toBeInTheDocument()
  })

  it('shows the doctor’s instruction for a drug (its own notes), which the form saves with it', () => {
    render(
      <StageDataView
        stage={stage({
          medications: [
            {
              medication: 'Ibuprofen 400mg',
              quantity: 6,
              notes: 'After food, not on an empty stomach',
            },
          ],
        })}
      />
    )

    expect(
      within(cardOf('Ibuprofen 400mg')).getByText('After food, not on an empty stomach')
    ).toBeInTheDocument()
  })

  it('says only "Free text" for a drug saved with no quantity, and does not invent one', () => {
    render(
      <StageDataView
        stage={stage({
          medications: [{ medication: 'Chlorhexidine rinse', inventoryItemId: null }],
        })}
      />
    )

    const card = within(cardOf('Chlorhexidine rinse'))
    expect(card.getByText('Free text')).toBeInTheDocument()
    expect(card.queryByText(/qty/)).toBeNull()
  })
})

// Task 8.22-F-5(b) (P2-231): the card showed Duration as the bare number the form saved ("5") while the dialog and
// the printed paper said "5 days". It reads through the paper's own rule (`durationText`), so the three agree:
// a number is days ("1 day" for one), words the doctor wrote are kept as written, and a blank is not drawn.
describe('the Duration on a prescription card', () => {
  const durationOf = (duration: unknown) => {
    render(
      <StageDataView
        stage={stage({
          medications: [{ medication: 'Amoxicillin 500mg', duration, quantity: 21 }],
        })}
      />
    )
    return within(cardOf('Amoxicillin 500mg'))
  }

  it('"5" reads "5 days"', () => {
    const card = durationOf('5')
    expect(card.getByText('Duration')).toBeInTheDocument()
    expect(card.getByText('5 days')).toBeInTheDocument()
  })

  it('"1" reads "1 day", not "1 days"', () => {
    const card = durationOf('1')
    expect(card.getByText('1 day')).toBeInTheDocument()
    expect(card.queryByText('1 days')).toBeNull()
  })

  it('a number saved as a number reads the same way', () => {
    expect(durationOf(7).getByText('7 days')).toBeInTheDocument()
  })

  it('words the doctor wrote are shown as typed', () => {
    const card = durationOf('2 weeks')
    expect(card.getByText('2 weeks')).toBeInTheDocument()
    expect(card.queryByText(/days/)).toBeNull()
    expect(card.queryByText('2 weeks days')).toBeNull()
  })

  it('"until finished" is kept as written', () => {
    expect(durationOf('until finished').getByText('until finished')).toBeInTheDocument()
  })

  it('a blank or missing duration draws no Duration line at all', () => {
    expect(durationOf('   ').queryByText('Duration')).toBeNull()
  })

  it('the older one-drug shape reads in days too', () => {
    render(
      <StageDataView
        stage={stage({ medication: 'Amoxicillin 500mg', dosage: '500mg', duration: '5' })}
      />
    )
    expect(screen.getByText('5 days')).toBeInTheDocument()
  })
})

describe('the older shapes a prescription stage may carry', () => {
  it('lists the drugs of a stage saved under the capitalised keys', () => {
    render(
      <StageDataView
        stage={stage({
          Prescriptions: [
            {
              Prescription: 'Ibuprofen 400mg',
              dosage: '400mg',
              inventoryItemId: 'item-2',
              quantity: 6,
            },
          ],
        })}
      />
    )

    const card = within(cardOf('Ibuprofen 400mg'))
    expect(card.getByText('400mg')).toBeInTheDocument()
    expect(card.getByText('Inventory · qty 6')).toBeInTheDocument()
  })

  it('shows the one drug of a stage saved in the old single-drug shape', () => {
    render(
      <StageDataView
        stage={stage({
          medication: 'Amoxicillin 500mg',
          dosage: '500mg',
          frequency: 'TDS',
          duration: '5',
        })}
      />
    )

    expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument()
    expect(screen.getByText('500mg')).toBeInTheDocument()
    expect(screen.getByText('TDS')).toBeInTheDocument()
  })

  it('shows nothing made up for a stage with no drug at all', () => {
    render(<StageDataView stage={stage({})} />)

    expect(screen.queryByText(/Drug 1/)).toBeNull()
  })
})

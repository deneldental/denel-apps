/**
 * Task 8.22-F-3 (P2-229) — Add stage no longer offers "Treatment Plan — Planned treatments".
 *
 * A plan comes from the estimate now (reception's confirm makes it). A doctor who added a Treatment Plan stage by
 * hand got a SECOND plan with its items, because the server still creates one when such a stage is saved (register
 * P2-99; the route is untouched). The picker leaves the type out. A stage of that type that already exists is
 * still named, still shown on the case page and still edits.
 *
 * The sheet is real. The network is stubbed; `react-odontogram` is a stand-in.
 */
import { render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

vi.mock('react-odontogram', () => ({ Odontogram: () => null }))
vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/lib/actions/items', () => ({
  getItems: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/lib/actions/services', () => ({
  getServices: vi.fn(async () => ({ success: true, data: [] })),
}))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: true, isLoading: false }),
}))

import { AddStageSheet } from '@/features/patient-cases/components/add-stage-sheet'
import type { CaseStage } from '@/features/patient-cases/components/case-detail-sheet'
import { StageDataView } from '@/features/patient-cases/components/stage-detail-sheet'
import { stageLabel } from '@/features/patient-cases/stage-labels'
import { api } from '@/lib/api-client'

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => ({
    success: true,
    data: path.startsWith('/api/lookups/') ? [] : null,
  })) as never)
})
afterEach(() => vi.resetAllMocks())

/** The stage types the picker offers, as "<name> <what it is>" (the accessible name of each button). */
const OFFERED = [
  'Presenting Complaint What the patient is reporting now',
  'History of Presenting Complaints Prior occurrences of the same complaint',
  'Past Medical & Surgical History Relevant medical / surgical background',
  'Drug History & Allergies Prescriptions taken + known allergies',
  'Social History Smoking, alcohol, occupation, etc.',
  'Examination Findings + dental chart',
  'Diagnosis Working clinical diagnosis',
  'Prescription Prescriptions dispensed',
  'Review Recall / follow-up — general or ortho',
]

const STORED_PLAN_STAGE: CaseStage = {
  id: 'stage-tp',
  caseId: 'case-1',
  stageType: 'treatment_plan',
  visitDate: '2026-11-10',
  planItemId: null,
  createdAt: '2026-11-10T09:05:00.000Z',
  createdBy: { id: 'u-1', name: 'Dr Mensah' },
  data: {
    stages: [
      {
        name: 'Stage 1',
        entries: [
          {
            serviceId: 'svc-1',
            serviceName: 'Filling',
            cost: 30000,
            discount: 0,
            finalCost: 30000,
            notes: '',
          },
        ],
      },
    ],
  },
}

describe('the Add stage list', () => {
  it('offers nine stage types, and Treatment Plan is not one of them', async () => {
    renderWithRouter(
      <AddStageSheet
        caseId="case-1"
        patientId="pat-1"
        open
        onOpenChange={vi.fn()}
        isOrtho={false}
        onSuccess={vi.fn()}
      />
    )
    await screen.findByText('Select a stage type to add')

    for (const name of OFFERED) {
      expect(screen.getByRole('button', { name }), name).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: /treatment plan/i })).not.toBeInTheDocument()
    expect(screen.queryByText('Planned treatments')).not.toBeInTheDocument()
    expect(screen.queryByText('Treatment Plan')).not.toBeInTheDocument()
  })

  it('an ortho patient’s list is the same nine: nothing ortho-only brings it back', async () => {
    renderWithRouter(
      <AddStageSheet
        caseId="case-1"
        patientId="pat-1"
        open
        onOpenChange={vi.fn()}
        isOrtho
        onSuccess={vi.fn()}
      />
    )
    await screen.findByText('Select a stage type to add')

    expect(screen.queryByRole('button', { name: /treatment plan/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: OFFERED[8] })).toBeInTheDocument()
  })
})

describe('a Treatment Plan stage that already exists', () => {
  it('is still named by the shared map', () => {
    expect(stageLabel('treatment_plan')).toBe('Treatment Plan')
  })

  it('still shows its treatments on the case page', () => {
    render(<StageDataView stage={STORED_PLAN_STAGE} />)

    expect(screen.getByText('Stage 1')).toBeInTheDocument()
    expect(screen.getByText('Filling')).toBeInTheDocument()
  })

  it('still opens for edit, with its form and its Update button', async () => {
    renderWithRouter(
      <AddStageSheet
        caseId="case-1"
        patientId="pat-1"
        open
        onOpenChange={vi.fn()}
        isOrtho={false}
        editStage={STORED_PLAN_STAGE}
        onSuccess={vi.fn()}
      />
    )

    expect(await screen.findByText('Edit stage')).toBeInTheDocument()
    // The sheet names the stage it is editing, though the picker no longer lists the type.
    expect(screen.getByText('Treatment Plan')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Stage 1')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Search services to add…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Update stage' })).toBeInTheDocument()
  })
})

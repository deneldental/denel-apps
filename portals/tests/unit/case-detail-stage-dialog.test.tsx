/**
 * Task 8.14 (X4, P2-11): the case page's words.
 *
 * Removing a stage is a soft delete (`DELETE /api/patient-cases/:id/stages/:stageId` sets `deletedAt`
 * and `deletedById`, writes an audit row, answers `softDeleted: true`); nothing else is undone. The
 * dialog said "permanently remove", which was not true, and for a prescription stage it did not say
 * that the stock already taken for the drugs stays taken. The page also named only nine of the
 * stages (the other five read as raw keys), and headed every group of stages that belong to no plan
 * item "Unlinked Stages", even when that was all the visit had.
 *
 * The page is real. The network, the permissions and the sheets it opens are stubbed.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithRouter } from './_test-utils'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/permissions-context', () => ({ useCan: () => true }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isAdmin: true, isLoading: false }),
}))
// The sheets the page opens are not what is under test.
vi.mock('@/features/patient-cases/components/add-stage-sheet', () => ({
  AddStageSheet: () => null,
}))
vi.mock('@/features/patient-cases/components/case-print-sheet', () => ({
  CasePrintSheet: () => null,
}))
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: () => null,
}))

import { toast } from 'sonner'
import CaseDetailPage from '@/features/patient-cases/pages/case-detail-page'
import { api } from '@/lib/api-client'

const stage = (id: string, stageType: string, by: string, planItemId: string | null = null) => ({
  id,
  caseId: 'case-1',
  stageType,
  data: {},
  visitDate: '2026-11-10',
  planItemId,
  createdAt: '2026-11-10T09:05:00.000Z',
  createdBy: { id: 'u-1', name: by },
})

const ROOT_CANAL = {
  id: 'pi-1',
  planId: 'plan-1',
  procedureName: 'Root canal',
  serviceId: null,
  estimatedCost: '0',
  status: 'pending',
  sortOrder: 0,
}

function caseWith(stages: unknown[], planItems: unknown[] = []) {
  return {
    id: 'case-1',
    caseNumber: 'CASE-00001',
    status: 'open',
    chiefComplaint: null,
    createdAt: '2026-11-10T09:00:00.000Z',
    createdBy: { id: 'u-1', name: 'Dr Mensah' },
    stages,
    plan: null,
    planItems,
  }
}

function mount(data: ReturnType<typeof caseWith>) {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path === '/api/patient-cases/case-1') return { success: true, data }
    if (path === '/api/patients/pat-1') return { success: true, data: { name: 'Ama Mensah' } }
    return { success: true, data: null }
  }) as never)
  return renderWithRouter(
    <Routes>
      <Route path="/patients/:patientId/cases/:caseId" element={<CaseDetailPage />} />
    </Routes>,
    { initialRoute: '/patients/pat-1/cases/case-1' }
  )
}

/** The card of the stage a person is shown as "by <name>". */
const cardBy = (name: string) =>
  screen.getByText(`by ${name}`).closest('div.relative') as HTMLElement

beforeEach(() => {
  vi.mocked(api.delete).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

describe('removing a stage', () => {
  const TWO = caseWith([
    stage('st-1', 'presenting_complaint', 'Nurse One'),
    stage('st-2', 'prescription', 'Nurse Two'),
  ])

  it("the delete dialog does not say 'permanently'", async () => {
    mount(TWO)
    await screen.findByText('by Nurse One')

    fireEvent.click(within(cardBy('Nurse One')).getByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog')
    // The removal is a soft delete: the stage is kept, marked removed, with who and when.
    expect(dialog.textContent ?? '').not.toMatch(/permanent/i)
    expect(within(dialog).getByText('Remove stage')).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      'This takes the stage off the case. The system keeps a record of who removed it and when.'
    )
    expect(dialog.textContent ?? '').not.toMatch(/stock/i)
  })

  it("a prescription stage's dialog says stock is not put back", async () => {
    mount(TWO)
    await screen.findByText('by Nurse Two')

    fireEvent.click(within(cardBy('Nurse Two')).getByRole('button', { name: 'Delete' }))

    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'This takes the stage off the case. The system keeps a record of who removed it and when.'
    )
    expect(dialog).toHaveTextContent('Stock already taken for it is not put back.')
    expect(dialog.textContent ?? '').not.toMatch(/permanent/i)
  })

  it('the question follows the stage asked about, not the one asked about before', async () => {
    mount(TWO)
    await screen.findByText('by Nurse Two')
    fireEvent.click(within(cardBy('Nurse Two')).getByRole('button', { name: 'Delete' }))
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    fireEvent.click(within(cardBy('Nurse One')).getByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('dialog')).not.toHaveTextContent('Stock already taken')
  })

  it('confirming removes that stage, with the verb the dialog uses', async () => {
    mount(TWO)
    await screen.findByText('by Nurse One')
    fireEvent.click(within(cardBy('Nurse One')).getByRole('button', { name: 'Delete' }))

    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' })
    )

    await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1))
    expect(api.delete).toHaveBeenCalledWith('/api/patient-cases/case-1/stages/st-1')
    await waitFor(() => expect(screen.queryByText('by Nurse One')).toBeNull())
    expect(screen.getByText('by Nurse Two')).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith('Stage removed')
  })

  it('a removal the server refuses says "Failed to remove stage", as the dialog and "Stage removed" do', async () => {
    vi.mocked(api.delete).mockResolvedValue({ success: false, error: 'Not allowed' } as never)
    mount(TWO)
    await screen.findByText('by Nurse One')
    fireEvent.click(within(cardBy('Nurse One')).getByRole('button', { name: 'Delete' }))

    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' })
    )

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to remove stage'))
    expect(toast.error).not.toHaveBeenCalledWith('Failed to delete stage')
    expect(toast.success).not.toHaveBeenCalled()
    // Nothing was removed: the stage is still on the page.
    expect(screen.getByText('by Nurse One')).toBeInTheDocument()
  })
})

describe('the stage names and group headings on the page', () => {
  it('a stage the old map lacked is named in words, on the card and on the calendar tile', async () => {
    const { container } = mount(
      caseWith([
        stage('st-1', 'presenting_complaint', 'Nurse One'),
        stage('st-2', 'social_history', 'Nurse Two'),
      ])
    )
    await screen.findByText('by Nurse One')

    expect(within(cardBy('Nurse One')).getByText('Presenting Complaint')).toBeInTheDocument()
    expect(within(cardBy('Nurse Two')).getByText('Social History')).toBeInTheDocument()
    expect(screen.queryByText('presenting_complaint')).toBeNull()
    expect(screen.queryByText('social_history')).toBeNull()
    // The visit's tile on the calendar names its stages. Compared as text: a selector on the attribute
    // value matches whatever the capitals (jsdom's selector engine ignores them), the words do not.
    const tileTitles = Array.from(container.querySelectorAll('[title]')).map((el) =>
      el.getAttribute('title')
    )
    expect(tileTitles).toContain('Presenting Complaint, Social History')
  })

  it('an unknown stage type reads as words, not as its key', async () => {
    mount(caseWith([stage('st-1', 'some_new_stage', 'Nurse One')]))
    await screen.findByText('by Nurse One')

    expect(within(cardBy('Nurse One')).getByText('Some New Stage')).toBeInTheDocument()
    expect(screen.queryByText('some_new_stage')).toBeNull()
  })

  it('a visit whose stages are tied to no plan item has no heading over them', async () => {
    mount(
      caseWith([
        stage('st-1', 'presenting_complaint', 'Nurse One'),
        stage('st-2', 'prescription', 'Nurse Two'),
      ])
    )
    await screen.findByText('by Nurse One')

    expect(screen.queryByText(/unlinked/i)).toBeNull()
    expect(screen.queryByText('Notes not tied to a treatment')).toBeNull()
  })

  it('beside a stage tied to a plan item, the others are "Notes not tied to a treatment"', async () => {
    mount(
      caseWith(
        [
          stage('st-1', 'prescription', 'Nurse One', 'pi-1'),
          stage('st-2', 'presenting_complaint', 'Nurse Two'),
        ],
        [ROOT_CANAL]
      )
    )
    await screen.findByText('by Nurse One')

    expect(screen.getByRole('heading', { name: 'Root canal' })).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Notes not tied to a treatment' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/unlinked/i)).toBeNull()
  })
})

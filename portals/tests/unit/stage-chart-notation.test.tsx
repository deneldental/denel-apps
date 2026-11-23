/**
 * Task 8.14 (P2-10): the case dental chart stores FDI, whatever notation the clinic shows.
 *
 * Settings promised "Records always store FDI numbers, so switching is safe", and the case chart kept
 * Universal 1–32 (`['30']`), drew the Universal numbers whatever the clinic chose, and the patient app
 * printed the stored numbers as if they were FDI. Now the chart stores FDI (`notation: 'fdi'` marks
 * the row) and the clinic's notation only changes the label of a tooth. A chart saved before has no
 * marker and is read as Universal, so it still opens on the right teeth; saving it again writes FDI.
 *
 * The sheet and the detail view are real. `react-odontogram` is a stand-in that shows what it was
 * given (its notation, the teeth it marks) and reports a click on tooth 46 as the library does
 * (every notation of the tooth, the way `ToothDetail` carries them).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

vi.mock('react-odontogram', () => ({
  Odontogram: (props: {
    notation?: string
    teethConditions?: unknown[]
    onChange?: (teeth: unknown[]) => void
  }) => (
    <div
      data-testid="odontogram"
      data-notation={props.notation}
      data-conditions={JSON.stringify(props.teethConditions ?? [])}
    >
      <button
        type="button"
        onClick={() =>
          props.onChange?.([
            {
              id: 'teeth-46',
              notations: { fdi: '46', universal: '30', palmer: 'LR6' },
              type: 'molar',
            },
          ])
        }
      >
        Click tooth 46
      </button>
    </div>
  ),
}))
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
import { CasePrintSheet } from '@/features/patient-cases/components/case-print-sheet'
import { StageDataView } from '@/features/patient-cases/components/stage-detail-sheet'
import { api } from '@/lib/api-client'

const CARIES = { type: 'caries', label: 'Caries / Decay', color: '#ef4444' }

function chartStage(data: Record<string, unknown>): CaseStage {
  return {
    id: 'stage-1',
    caseId: 'case-1',
    stageType: 'examination',
    data: { subType: 'chart', ...data },
    visitDate: '2026-11-10',
    planItemId: null,
    createdAt: '2026-11-10T09:05:00.000Z',
    createdBy: { id: 'u-1', name: 'Dr Mensah' },
  }
}

/** A chart saved before Task 8.14: Universal numbers, no marker. */
const V1_STAGE = chartStage({
  conditions: [{ ...CARIES, teeth: ['30'] }],
  chartNotes: 'Sensitive on cold',
})
/** A chart saved from then on. */
const MARKED_STAGE = chartStage({ notation: 'fdi', conditions: [{ ...CARIES, teeth: ['11'] }] })

/** The clinic's `clinical:charting_preferences` (null = never saved: FDI). */
function clinicShows(notationSystem: string | null) {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.includes('clinical:charting_preferences')) {
      return { success: true, data: notationSystem ? { notationSystem } : null }
    }
    return { success: true, data: path.startsWith('/api/lookups/') ? [] : null }
  }) as never)
}

beforeAll(installRadixPolyfills)
beforeEach(() => {
  clinicShows(null)
  vi.mocked(api.post).mockImplementation((async (_path: string, body: Record<string, unknown>) => ({
    success: true,
    data: { id: 'stage-new', ...body },
  })) as never)
  vi.mocked(api.patch).mockImplementation((async (
    _path: string,
    body: Record<string, unknown>
  ) => ({
    success: true,
    data: { id: 'stage-1', ...body },
  })) as never)
})
afterEach(() => vi.clearAllMocks())

const chart = () => screen.getByTestId('odontogram')
/** What the stand-in was told to colour, as ids. */
const markedIds = () =>
  (JSON.parse(chart().dataset.conditions ?? '[]') as Array<{ teeth: string[] }>).flatMap(
    (condition) => condition.teeth
  )

function mountAdd() {
  const onSuccess = vi.fn()
  renderWithRouter(
    <AddStageSheet
      caseId="case-1"
      patientId="pat-1"
      open
      onOpenChange={vi.fn()}
      isOrtho={false}
      onSuccess={onSuccess}
    />
  )
  return { onSuccess }
}

function mountEdit(stage: CaseStage) {
  const onOpenChange = vi.fn()
  renderWithRouter(
    <AddStageSheet
      caseId="case-1"
      patientId="pat-1"
      open
      onOpenChange={onOpenChange}
      isOrtho={false}
      editStage={stage}
      onSuccess={vi.fn()}
    />
  )
  return { onOpenChange }
}

/** Add → Examination → Dental Chart. */
async function openAddChart() {
  fireEvent.click(await screen.findByRole('button', { name: /Examination/ }))
  fireEvent.click(await screen.findByRole('button', { name: /Dental Chart/ }))
  await screen.findByTestId('odontogram')
}

/** Click tooth 46 on the chart, choose Caries and press Mark. */
async function markCariesOn46() {
  fireEvent.click(screen.getByRole('button', { name: 'Click tooth 46' }))
  fireEvent.click(screen.getByRole('combobox'))
  fireEvent.click(await screen.findByRole('option', { name: 'Caries / Decay' }))
  fireEvent.click(screen.getByRole('button', { name: 'Mark' }))
}

describe('adding a dental chart', () => {
  it("marking 46 posts ['46'] and notation fdi", async () => {
    mountAdd()
    await openAddChart()

    await markCariesOn46()
    fireEvent.click(screen.getByRole('button', { name: 'Save chart' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    const [path, body] = vi.mocked(api.post).mock.calls[0] as [string, Record<string, unknown>]
    expect(path).toBe('/api/patient-cases/case-1/stages')
    expect(body.stageType).toBe('examination')
    expect(body.data).toEqual({
      subType: 'chart',
      conditions: [{ ...CARIES, teeth: ['46'] }],
      notation: 'fdi',
    })
  })

  it('draws the marked tooth on the chart by its FDI id, and says so in the clinic notation', async () => {
    mountAdd()
    await openAddChart()
    expect(chart()).toHaveAttribute('data-notation', 'FDI')

    await markCariesOn46()

    expect(markedIds()).toEqual(['teeth-46'])
    expect(
      within(screen.getByText('Marked conditions').parentElement as HTMLElement).getByText('46')
    ).toBeInTheDocument()
  })

  it('a chart with nothing marked is still saved as FDI', async () => {
    mountAdd()
    await openAddChart()

    fireEvent.click(screen.getByRole('button', { name: 'Save chart' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect((vi.mocked(api.post).mock.calls[0][1] as { data: unknown }).data).toEqual({
      subType: 'chart',
      notation: 'fdi',
    })
  })
})

/** The conditions as the sheet lists them under "Marked conditions". */
const markedList = () => within(screen.getByText('Marked conditions').parentElement as HTMLElement)

describe('editing a chart', () => {
  it("a v1 chart ['30'] shows 46 and an edit saves ['46']", async () => {
    mountEdit(V1_STAGE)
    await screen.findByTestId('odontogram')

    // Universal 30 is FDI 46: coloured by its FDI id, listed as 46.
    expect(markedIds()).toEqual(['teeth-46'])
    expect(markedList().getByText('46')).toBeInTheDocument()
    expect(markedList().queryByText('30')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Update chart' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    const [path, body] = vi.mocked(api.patch).mock.calls[0] as [string, Record<string, unknown>]
    expect(path).toBe('/api/patient-cases/case-1/stages/stage-1')
    expect(body.data).toEqual({
      subType: 'chart',
      conditions: [{ ...CARIES, teeth: ['46'] }],
      chartNotes: 'Sensitive on cold',
      notation: 'fdi',
    })
  })

  it("a marked chart ['11'] opens as 11 and saves ['11']: the marker is what tells it from Universal", async () => {
    mountEdit(MARKED_STAGE)
    await screen.findByTestId('odontogram')

    expect(markedIds()).toEqual(['teeth-11'])
    expect(markedList().getByText('11')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Update chart' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect((vi.mocked(api.patch).mock.calls[0][1] as { data: unknown }).data).toEqual({
      subType: 'chart',
      notation: 'fdi',
      conditions: [{ ...CARIES, teeth: ['11'] }],
    })
  })

  it('a value that is no tooth is dropped on the way in, not thrown on', async () => {
    mountEdit(chartStage({ conditions: [{ ...CARIES, teeth: ['30', '99', 'x'] }] }))
    await screen.findByTestId('odontogram')

    expect(markedIds()).toEqual(['teeth-46'])
  })

  it('a chart with no conditions at all still opens', async () => {
    mountEdit(chartStage({ chartNotes: 'Nothing to mark' }))

    expect(await screen.findByTestId('odontogram')).toBeInTheDocument()
    expect(markedIds()).toEqual([])
  })
})

describe('the clinic notation changes the label, never what is stored', () => {
  it('a Palmer clinic sees LR6 but saves 46', async () => {
    clinicShows('palmer')
    mountAdd()
    await openAddChart()
    await waitFor(() => expect(chart()).toHaveAttribute('data-notation', 'Palmer'))

    fireEvent.click(screen.getByRole('button', { name: 'Click tooth 46' }))
    expect(screen.getByText('LR6')).toBeInTheDocument()
    expect(screen.queryByText('46')).toBeNull()
    fireEvent.click(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: 'Caries / Decay' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark' }))
    expect(markedList().getByText('LR6')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save chart' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect((vi.mocked(api.post).mock.calls[0][1] as { data: unknown }).data).toEqual({
      subType: 'chart',
      conditions: [{ ...CARIES, teeth: ['46'] }],
      notation: 'fdi',
    })
  })

  it('a Universal clinic sees 30 but saves 46', async () => {
    clinicShows('universal')
    mountAdd()
    await openAddChart()
    await waitFor(() => expect(chart()).toHaveAttribute('data-notation', 'Universal'))

    await markCariesOn46()
    expect(markedList().getByText('30')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save chart' }))

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect((vi.mocked(api.post).mock.calls[0][1] as { data: unknown }).data).toEqual({
      subType: 'chart',
      conditions: [{ ...CARIES, teeth: ['46'] }],
      notation: 'fdi',
    })
  })

  it('an old chart is labelled in the clinic notation too, and coloured on the same tooth', async () => {
    clinicShows('palmer')
    mountEdit(V1_STAGE)
    await waitFor(() => expect(chart()).toHaveAttribute('data-notation', 'Palmer'))

    expect(markedIds()).toEqual(['teeth-46'])
    expect(markedList().getByText('LR6')).toBeInTheDocument()
  })
})

describe('the case page and the print sheet read a chart the same way', () => {
  it('a chart saved before opens on its FDI teeth: coloured by id, listed as 46', async () => {
    renderWithRouter(<StageDataView stage={V1_STAGE} />)
    await screen.findByTestId('odontogram')

    expect(markedIds()).toEqual(['teeth-46'])
    expect(screen.getByText('— 46')).toBeInTheDocument()
    expect(screen.queryByText('— 30')).toBeNull()
    expect(screen.getByText('Sensitive on cold')).toBeInTheDocument()
  })

  it('a marked chart is read as stored: 11 is 11, not Universal 11 (FDI 23)', async () => {
    renderWithRouter(<StageDataView stage={MARKED_STAGE} />)
    await screen.findByTestId('odontogram')

    expect(markedIds()).toEqual(['teeth-11'])
    expect(screen.getByText('— 11')).toBeInTheDocument()
  })

  it('a Palmer clinic sees the chart in Palmer and the list as LR6, from either kind of chart', async () => {
    clinicShows('palmer')
    renderWithRouter(
      <>
        <StageDataView stage={V1_STAGE} />
        <StageDataView stage={MARKED_STAGE} />
      </>
    )
    await waitFor(() =>
      expect(
        screen.getAllByTestId('odontogram').every((c) => c.dataset.notation === 'Palmer')
      ).toBe(true)
    )

    expect(screen.getByText('— LR6')).toBeInTheDocument()
    expect(screen.getByText('— UR1')).toBeInTheDocument()
  })

  it('an unknown stage type is described in words, not by its key', () => {
    renderWithRouter(<StageDataView stage={{ ...V1_STAGE, stageType: 'some_new_stage' }} />)

    expect(screen.getByText(/Some New Stage/)).toBeInTheDocument()
    expect(screen.queryByText(/some_new_stage/)).toBeNull()
  })

  it('the print sheet shows the same teeth and the same stage name as the case page', async () => {
    renderWithRouter(
      <CasePrintSheet
        caseData={{
          id: 'case-1',
          caseNumber: 'CASE-00001',
          status: 'open',
          chiefComplaint: null,
          createdAt: '2026-11-10T09:00:00.000Z',
          createdBy: null,
          stages: [
            V1_STAGE,
            { ...MARKED_STAGE, id: 'stage-2' },
            { ...V1_STAGE, id: 'stage-3', stageType: 'some_new_stage', data: {} },
          ],
        }}
        patientName="Ama Mensah"
        open
        onOpenChange={vi.fn()}
      />
    )
    await screen.findAllByTestId('odontogram')

    expect(screen.getByText('— 46')).toBeInTheDocument()
    expect(screen.getByText('— 11')).toBeInTheDocument()
    expect(screen.getAllByText('Examination')).toHaveLength(2)
    expect(screen.getByText('Some New Stage')).toBeInTheDocument()
    expect(screen.queryByText('some_new_stage')).toBeNull()
  })
})

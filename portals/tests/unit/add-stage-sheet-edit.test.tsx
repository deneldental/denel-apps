/**
 * Task 8.14: the Edit stage sheet.
 *
 * 1. (X-found, P2-11's selects) The plan-item select of the edit sheet listed "None / Unlinked" as an
 *    item with the value "": Radix Select refuses an item with an empty-string value and throws as
 *    the item is drawn, so opening Edit on a stage of a case that has a plan could not work. Both
 *    selects now read "None (not tied to a treatment)".
 * 2. (carried from Task 8.13's review) An untouched Edit stage asked "Discard unsaved changes?" and
 *    armed the browser's leave-page prompt, because the form was compared with an empty one instead of
 *    with what it starts as: the stored stage the sheet seeds itself from (and, for an old dental
 *    chart, the same chart read as FDI, which is not the person's work either).
 *
 * The sheet is real. The network is stubbed; `react-odontogram` is a stand-in.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { browserAsks } from './_browser-asks'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

vi.mock('react-odontogram', () => ({
  Odontogram: (props: { onChange?: (teeth: unknown[]) => void }) => (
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
import { api } from '@/lib/api-client'

const PLAN_ITEMS = [{ id: 'pi-1', procedureName: 'Root canal', status: 'pending' }]
const NONE = 'None (not tied to a treatment)'

function stage(overrides: Partial<CaseStage> & { data: Record<string, unknown> }): CaseStage {
  return {
    id: 'stage-1',
    caseId: 'case-1',
    stageType: 'presenting_complaint',
    visitDate: '2026-11-10',
    planItemId: null,
    createdAt: '2026-11-10T09:05:00.000Z',
    createdBy: { id: 'u-1', name: 'Dr Mensah' },
    ...overrides,
  }
}

const COMPLAINT = stage({ data: { items: [], notes: 'Pain on chewing' } })
const V1_CHART = stage({
  stageType: 'examination',
  data: {
    subType: 'chart',
    conditions: [{ type: 'caries', label: 'Caries / Decay', color: '#ef4444', teeth: ['30'] }],
  },
})

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(api.get).mockImplementation((async (path: string) => ({
    success: true,
    data: path.startsWith('/api/lookups/') ? [] : null,
  })) as never)
  vi.mocked(api.patch).mockImplementation((async (
    _path: string,
    body: Record<string, unknown>
  ) => ({
    success: true,
    data: { id: 'stage-1', ...body },
  })) as never)
  vi.mocked(api.post).mockImplementation((async (_path: string, body: Record<string, unknown>) => ({
    success: true,
    data: { id: 'stage-new', ...body },
  })) as never)
})
afterEach(() => vi.clearAllMocks())

function mount(editStage?: CaseStage, planItems?: typeof PLAN_ITEMS) {
  const onOpenChange = vi.fn()
  const onSuccess = vi.fn()
  const { unmount } = renderWithRouter(
    <AddStageSheet
      caseId="case-1"
      patientId="pat-1"
      open
      onOpenChange={onOpenChange}
      isOrtho={false}
      editStage={editStage}
      planItems={planItems}
      onSuccess={onSuccess}
    />
  )
  return { onOpenChange, onSuccess, unmount }
}

/** The select under "Related Plan Item" (the lookup pickers of the forms are comboboxes too). */
const planSelect = () =>
  (screen.getByText('Related Plan Item').parentElement as HTMLElement).querySelector(
    '[role="combobox"]'
  ) as HTMLElement

describe('the plan-item select of the stage sheet', () => {
  it('opening Edit on a plan-less stage does not throw', async () => {
    mount(COMPLAINT, PLAN_ITEMS)

    expect(await screen.findByText('Edit stage')).toBeInTheDocument()
    // Nothing is chosen: the box says what "no plan item" means, as the add sheet's "None" does.
    expect(planSelect()).toHaveTextContent(NONE)
  })

  it('opening Edit on a stage tied to a plan item shows that item', async () => {
    mount(stage({ data: COMPLAINT.data, planItemId: 'pi-1' }), PLAN_ITEMS)

    await screen.findByText('Edit stage')
    expect(planSelect()).toHaveTextContent('Root canal')
  })

  it('"None" reads the same in the edit sheet and in the add sheet', async () => {
    const edit = mount(COMPLAINT, PLAN_ITEMS)
    await screen.findByText('Edit stage')
    fireEvent.click(planSelect())
    expect(await screen.findByRole('option', { name: NONE })).toBeInTheDocument()
    expect(screen.queryByText(/unlinked/i)).toBeNull()
    expect(edit.onOpenChange).not.toHaveBeenCalled()
  })

  it('"None" reads that way when adding a stage too', async () => {
    mount(undefined, PLAN_ITEMS)
    fireEvent.click(
      await screen.findByRole('button', { name: /^Presenting Complaint What the patient/ })
    )

    fireEvent.click(planSelect())

    expect(await screen.findByRole('option', { name: NONE })).toBeInTheDocument()
    expect(screen.queryByText(/unlinked/i)).toBeNull()
  })

  it('choosing a plan item on a plan-less stage saves its id', async () => {
    mount(COMPLAINT, PLAN_ITEMS)
    await screen.findByText('Edit stage')
    fireEvent.click(planSelect())
    fireEvent.click(await screen.findByRole('option', { name: 'Root canal' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0][1]).toMatchObject({ planItemId: 'pi-1' })
  })

  it('a stage tied to a plan item is untied by choosing None', async () => {
    mount(stage({ data: COMPLAINT.data, planItemId: 'pi-1' }), PLAN_ITEMS)
    await screen.findByText('Edit stage')
    fireEvent.click(planSelect())
    fireEvent.click(await screen.findByRole('option', { name: NONE }))
    fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.patch).mock.calls[0][1]).toMatchObject({ planItemId: null })
  })
})

describe('the stage sheet and the console', () => {
  // The sheet has a title and no description line; Radix warns about that on every mount unless the
  // content says it has none on purpose (`aria-describedby={undefined}`, as the estimate sheet does).
  it('opening the sheet leaves no Radix "Missing Description" warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mount(COMPLAINT)
      await screen.findByText('Edit stage')

      const said = warn.mock.calls.map((call) => String(call[0]))
      expect(said.filter((text) => text.includes('Missing `Description`'))).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })
})

/**
 * The picker offers ten stage types, but Edit is offered on every stage of a case, so the sheet's
 * label of a legacy stage (or an estimate) printed its key ("dental_review").
 */
describe('the Edit stage sheet names the stage', () => {
  const LEGACY: Array<[type: string, words: string]> = [
    ['patient_concern', 'Patient Concern'],
    ['oral_health', 'Oral Health'],
    ['dental_review', 'Dental Review'],
    ['ortho_review', 'Ortho Review'],
    ['estimate', 'Estimate'],
  ]

  it('Edit on a legacy stage names it in words', async () => {
    for (const [type, words] of LEGACY) {
      const { unmount } = mount(stage({ stageType: type, data: {} }))

      expect(await screen.findByText(words, { selector: 'p' })).toBeInTheDocument()
      expect(screen.queryByText(type)).toBeNull()
      unmount()
    }
  })

  it('a stage the picker offers keeps the wording it has there', async () => {
    mount(stage({ stageType: 'history_of_presenting_complaint', data: {} }))

    expect(
      await screen.findByText('History of Presenting Complaints', { selector: 'p' })
    ).toBeInTheDocument()
  })
})

const notes = () => screen.getByLabelText('Additional notes')
const cancel = () => screen.getByRole('button', { name: 'Cancel' })
const asks = () => screen.queryByText('Discard unsaved changes?')

/**
 * The carried item: what the form starts as is the stored stage, so an Edit that nobody touched is
 * not "changed" (CLAUDE.md: a form's changed test compares with what the form STARTS as).
 */
describe('the Edit stage sheet and "Discard unsaved changes?"', () => {
  it('an untouched Edit stage does not ask and does not arm the browser', async () => {
    const { onOpenChange } = mount(COMPLAINT)
    expect(await screen.findByDisplayValue('Pain on chewing')).toBeInTheDocument()
    expect(browserAsks()).toBe(false)

    fireEvent.click(cancel())

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(asks()).toBeNull()
  })

  it('an untouched Edit of an old dental chart does not ask either: reading it as FDI is not work', async () => {
    const { onOpenChange } = mount(V1_CHART)
    await screen.findByText('Click tooth 46')
    expect(browserAsks()).toBe(false)

    fireEvent.click(cancel())

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(asks()).toBeNull()
  })

  it('changing a field of an Edit stage does ask', async () => {
    const { onOpenChange } = mount(V1_CHART)
    await screen.findByText('Click tooth 46')
    expect(browserAsks()).toBe(false)

    // A chart tooth toggle: tooth 46, a condition, Mark.
    fireEvent.click(screen.getByRole('button', { name: 'Click tooth 46' }))
    fireEvent.click(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: 'Crown' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark' }))

    expect(browserAsks()).toBe(true)
    fireEvent.click(cancel())
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('writing a note the stored stage did not have asks: a key only the form holds is work', async () => {
    mount(V1_CHART)
    await screen.findByText('Click tooth 46')
    expect(browserAsks()).toBe(false)

    fireEvent.change(screen.getByPlaceholderText('Additional chart findings…'), {
      target: { value: 'Mobile, check again' },
    })

    expect(browserAsks()).toBe(true)
  })

  // The Edit sheet starts as the stored stage: its two forms AND the visit date and the plan item
  // that sit beside them. The date and the plan item are saved with the stage, so they are work too.
  it('an untouched Edit stage tied to a plan item, with its date and plan item showing, does not ask', async () => {
    const { onOpenChange } = mount(stage({ data: COMPLAINT.data, planItemId: 'pi-1' }), PLAN_ITEMS)
    await screen.findByDisplayValue('Pain on chewing')
    expect(screen.getByLabelText('Visit date')).toHaveValue('2026-11-10')
    expect(planSelect()).toHaveTextContent('Root canal')
    expect(browserAsks()).toBe(false)

    fireEvent.click(cancel())

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(asks()).toBeNull()
  })

  it('changing only the visit date of an Edit stage asks', async () => {
    const { onOpenChange } = mount(COMPLAINT)
    await screen.findByDisplayValue('Pain on chewing')
    expect(browserAsks()).toBe(false)

    fireEvent.change(screen.getByLabelText('Visit date'), { target: { value: '2026-11-09' } })
    expect(browserAsks()).toBe(true)
    // The date the stage started with is where the form started: putting it back is untouched.
    fireEvent.change(screen.getByLabelText('Visit date'), { target: { value: '2026-11-10' } })
    expect(browserAsks()).toBe(false)

    fireEvent.change(screen.getByLabelText('Visit date'), { target: { value: '2026-11-09' } })
    fireEvent.click(cancel())
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('changing only the plan item of an Edit stage asks', async () => {
    const { onOpenChange } = mount(COMPLAINT, PLAN_ITEMS)
    await screen.findByDisplayValue('Pain on chewing')
    expect(browserAsks()).toBe(false)

    fireEvent.click(planSelect())
    fireEvent.click(await screen.findByRole('option', { name: 'Root canal' }))
    expect(browserAsks()).toBe(true)
    // None is where the form started: choosing it again is untouched.
    fireEvent.click(planSelect())
    fireEvent.click(await screen.findByRole('option', { name: NONE }))
    expect(browserAsks()).toBe(false)

    fireEvent.click(planSelect())
    fireEvent.click(await screen.findByRole('option', { name: 'Root canal' }))
    fireEvent.click(cancel())
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('typing in an Edit stage asks, and putting the stored text back makes it untouched again', async () => {
    mount(COMPLAINT)
    await screen.findByDisplayValue('Pain on chewing')

    fireEvent.change(notes(), { target: { value: 'Pain on chewing, left side' } })
    expect(browserAsks()).toBe(true)

    fireEvent.change(notes(), { target: { value: 'Pain on chewing' } })
    expect(browserAsks()).toBe(false)
  })

  // How the Edit sheet compares what it holds with where it started (stage data is plain JSON, and
  // this runs on every render once something has changed).
  it('a condition marked and taken away again leaves an Edit untouched: data is compared by value', async () => {
    mount(V1_CHART)
    await screen.findByText('Click tooth 46')

    fireEvent.click(screen.getByRole('button', { name: 'Click tooth 46' }))
    fireEvent.click(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: 'Crown' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark' }))
    expect(browserAsks()).toBe(true)

    // Taking it away leaves a NEW list of conditions that holds what the first one held.
    const removers = screen.getAllByRole('button', { name: '✕' })
    fireEvent.click(removers[removers.length - 1])

    expect(browserAsks()).toBe(false)
  })

  it('after a first change only the key that changed is serialised, not the images of the stage', async () => {
    const IMAGES = [{ name: 'xray.png', dataUrl: `data:image/png;base64,${'A'.repeat(5000)}` }]
    mount(
      stage({
        stageType: 'examination',
        data: { subType: 'diagnosis', diagnosisNotes: 'Sensitive', images: IMAGES },
      })
    )
    await screen.findByDisplayValue('Sensitive')
    const stringify = vi.spyOn(JSON, 'stringify')

    fireEvent.change(screen.getByPlaceholderText('Findings…'), {
      target: { value: 'Sensitive on cold' },
    })

    expect(browserAsks()).toBe(true)
    // Whatever else is serialised (query keys), it is never the images, nor the data that holds them.
    const serialised = stringify.mock.calls.map(([value]) => value as unknown)
    const holdsImages = (value: unknown) =>
      value === IMAGES ||
      (typeof value === 'object' &&
        value !== null &&
        (value as { images?: unknown }).images === IMAGES)
    expect(serialised.some(holdsImages)).toBe(false)
    stringify.mockRestore()
  })

  it('an Add stage keeps its rule: blank is untouched, anything chosen or typed is work', async () => {
    const { onOpenChange } = mount()
    fireEvent.click(
      await screen.findByRole('button', { name: /^Presenting Complaint What the patient/ })
    )
    await screen.findByLabelText('Additional notes')
    expect(browserAsks()).toBe(false)

    fireEvent.change(notes(), { target: { value: 'Toothache' } })
    expect(browserAsks()).toBe(true)
    fireEvent.click(cancel())

    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('after Discard the browser does not ask again, though the sheet is still open', async () => {
    const { onOpenChange } = mount(COMPLAINT)
    await screen.findByDisplayValue('Pain on chewing')
    fireEvent.change(notes(), { target: { value: 'Something else' } })
    fireEvent.click(cancel())

    fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    await waitFor(() => expect(browserAsks()).toBe(false))
  })

  it('after a saved Edit the browser does not ask either', async () => {
    const { onSuccess } = mount(COMPLAINT)
    await screen.findByDisplayValue('Pain on chewing')
    fireEvent.change(notes(), { target: { value: 'Pain on chewing, left side' } })
    expect(browserAsks()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Update stage' }))

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(browserAsks()).toBe(false))
  })
})

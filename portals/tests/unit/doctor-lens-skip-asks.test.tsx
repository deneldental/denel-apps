/**
 * Task 8.22-F-1 (P2-227) — "Skip" on the doctor's day list asks first.
 *
 * Skip sent the visit to reception-direct at once, with no question and no undo on the doctor's screen (only
 * reception's "Send to doctor for an estimate" brings it back), while Cancel and Remove ask. It now asks, in the
 * same kind of dialog reception's Cancel Estimate uses; the request and the toast after it are unchanged.
 *
 * The lens and its question are real. The sheets and dialogs beside it are probes.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/worklist', () => ({
  getDoctorWorklist: vi.fn(),
  routeVisit: vi.fn(),
}))
vi.mock('@/lib/actions/appointments', () => ({ updateAppointment: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: () => ({ rows: [], isLoading: false, error: null }),
}))
// Neighbouring sheets are not under test.
vi.mock('@/features/activity/components/create-estimate-sheet', () => ({
  CreateEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/create-treatment-plan-sheet', () => ({
  CreateTreatmentPlanSheet: () => null,
}))
vi.mock('@/features/activity/components/view-estimate-sheet', () => ({
  ViewEstimateSheet: () => null,
}))
vi.mock('@/features/activity/components/cancel-visit-dialog', () => ({
  CancelVisitDialog: () => null,
}))
vi.mock('@/features/clinical/components/clinical-treatment-plan-sheet', () => ({
  ClinicalTreatmentPlanSheet: () => null,
}))

import { toast } from 'sonner'
import { DoctorLens } from '@/features/activity/components/doctor-lens'
import { getDoctorWorklist, routeVisit, type WorklistVisit } from '@/lib/actions/worklist'
import { installRadixPolyfills } from './_service-lines-kit'
import { renderWithRouter } from './_test-utils'

beforeAll(installRadixPolyfills)
afterEach(() => vi.resetAllMocks())

const TITLE = 'Skip the estimate for this visit?'
// The second sentence is true only from check-in on and only until reception has billed the visit: reception's
// "Send to doctor for an estimate" button sits on the row of a patient who has arrived and has no invoice yet, and the
// doctor's Skip is also offered for a booked visit (fix round 1, M-5; the owner asked for the billing limit to be said,
// 2026-12-03, P2-286).
const BODY =
  'Reception will bill this visit directly. If you change your mind, reception can send it back to you once the patient has arrived, as long as nothing has been billed yet.'

/** A checked-in visit that is waiting for the doctor's estimate: it offers Create estimate and Skip. */
function waiting(name: string): WorklistVisit {
  return {
    appointmentId: `appt-${name}`,
    patientId: `pat-${name}`,
    patientName: name,
    patientPhone: null,
    doctorId: 'doc-1',
    doctorName: 'Dr. Mensah',
    date: '2026-12-03T09:00:00.000Z',
    status: 'checked_in',
    type: 'consultation',
    requiresEstimate: true,
    estimateStatus: 'awaiting_estimate',
    checkedInAt: null,
    hasPendingNote: false,
    treatmentBlocked: false,
    treatmentBlockedReason: null,
    estimateInvoiceId: null,
    estimateTotal: null,
    estimateInvoiceStatus: null,
    treatmentPlanId: null,
    visitPaidTotal: null,
  }
}

async function renderLens(visits: WorklistVisit[]) {
  vi.mocked(getDoctorWorklist).mockResolvedValue({
    success: true,
    data: { date: '2026-12-03', visits, unlinked: false },
  } as never)
  renderWithRouter(<DoctorLens date="2026-12-03" />)
  await screen.findByText(visits[0].patientName)
}

const rowOf = (name: string) =>
  screen.getByRole('link', { name }).closest('.shadow-sm') as HTMLElement

/** Press the row's Skip and wait for the question. */
async function ask(name: string) {
  fireEvent.click(within(rowOf(name)).getByRole('button', { name: /^skip$/i }))
  await screen.findByText(TITLE)
}

/** The answers are the question's own buttons (the row's Skip is hidden behind it). */
const answer = (name: string) => within(screen.getByRole('dialog')).getByRole('button', { name })

describe('Skip asks first (P2-227)', () => {
  it('pressing Skip sends nothing and shows the question', async () => {
    await renderLens([waiting('Abena')])

    await ask('Abena')

    expect(routeVisit).not.toHaveBeenCalled()
    expect(screen.getByText(TITLE)).toBeInTheDocument()
    // The words say what happens, and that reception can bring the visit back once the patient has arrived.
    expect(screen.getByText(BODY)).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('offers the two answers: Skip and Keep', async () => {
    await renderLens([waiting('Abena')])
    await ask('Abena')

    expect(answer('Skip')).toBeEnabled()
    expect(answer('Keep')).toBeEnabled()
  })

  it('Keep sends nothing and closes the question, leaving the row as it was', async () => {
    await renderLens([waiting('Abena')])
    await ask('Abena')

    fireEvent.click(answer('Keep'))

    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
    expect(routeVisit).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(within(rowOf('Abena')).getByRole('button', { name: /^skip$/i })).toBeEnabled()
    expect(within(rowOf('Abena')).getByRole('button', { name: /create estimate/i })).toBeEnabled()
  })

  it('"Skip" in the question sends the request once, with the toast and the reload it always had', async () => {
    vi.mocked(routeVisit).mockResolvedValue({
      success: true,
      data: { requiresEstimate: false },
    } as never)
    const visit = waiting('Abena')
    await renderLens([visit])
    const before = vi.mocked(getDoctorWorklist).mock.calls.length
    await ask('Abena')

    fireEvent.click(answer('Skip'))

    await waitFor(() => expect(routeVisit).toHaveBeenCalledTimes(1))
    // `false`: the visit no longer requires an estimate, so reception bills it directly.
    expect(routeVisit).toHaveBeenCalledWith(visit.appointmentId, false)
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Estimate skipped — reception will bill directly.')
    )
    await waitFor(() =>
      expect(vi.mocked(getDoctorWorklist).mock.calls.length).toBeGreaterThan(before)
    )
    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
  })

  it('two quick clicks on the answer send one request', async () => {
    let finish: (value: unknown) => void = () => undefined
    vi.mocked(routeVisit).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    await renderLens([waiting('Abena')])
    await ask('Abena')
    const confirm = answer('Skip')

    // Both clicks land before React has redrawn the buttons (inside one act): the second must not send.
    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    finish({ success: true, data: { requiresEstimate: false } })

    await waitFor(() => expect(routeVisit).toHaveBeenCalledTimes(1))
  })

  it('while the request is on its way both answers are off, and the question stays until it ends', async () => {
    let finish: (value: unknown) => void = () => undefined
    vi.mocked(routeVisit).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }) as never
    )
    await renderLens([waiting('Abena')])
    await ask('Abena')

    fireEvent.click(answer('Skip'))

    // The dialog's `busy` state: neither answer can be pressed again, and the question is still on screen.
    await waitFor(() => expect(answer('Skip')).toBeDisabled())
    expect(answer('Keep')).toBeDisabled()
    expect(screen.getByText(TITLE)).toBeInTheDocument()

    finish({ success: true, data: { requiresEstimate: false } })

    await waitFor(() => expect(screen.queryByText(TITLE)).not.toBeInTheDocument())
  })

  it('a refusal is said with the server’s sentence, and the list is not reloaded', async () => {
    vi.mocked(routeVisit).mockResolvedValue({
      success: false,
      error: 'Appointment not found',
    } as never)
    await renderLens([waiting('Abena')])
    const before = vi.mocked(getDoctorWorklist).mock.calls.length
    await ask('Abena')

    fireEvent.click(answer('Skip'))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Appointment not found'))
    expect(toast.success).not.toHaveBeenCalled()
    expect(vi.mocked(getDoctorWorklist).mock.calls.length).toBe(before)
  })

  it('the question is about the visit whose Skip was pressed, among several', async () => {
    vi.mocked(routeVisit).mockResolvedValue({
      success: true,
      data: { requiresEstimate: false },
    } as never)
    const abena = waiting('Abena')
    const yaw = waiting('Yaw')
    await renderLens([abena, yaw])

    await ask('Yaw')
    fireEvent.click(answer('Skip'))

    await waitFor(() => expect(routeVisit).toHaveBeenCalledTimes(1))
    expect(routeVisit).toHaveBeenCalledWith(yaw.appointmentId, false)
  })
})

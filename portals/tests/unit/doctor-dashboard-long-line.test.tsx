/**
 * Task 8.22 (found while taking the chapter 3 pictures) — a long Examination line cannot push the Recent
 * Medical Records card wider than its column.
 *
 * Seen live: a General Findings stage reads "General oral examination — Deep cavity on the lower right first
 * molar. Gums healthy. The tooth is tender to cold." on the doctor's Overview (the Examination summary of
 * Task 8.22-F). The row's text already carried `truncate`, but the box around the text, the row's right-hand
 * block and the card itself (a grid item, whose minimum width is its content unless it says `min-w-0`) did not,
 * so the line ran past the card's edge, pushed the time and the case number out of view and made the whole page
 * scroll sideways.
 *
 * jsdom does no layout, so the test reads the classes that make the clip work, as the Today's Appointments
 * title test (G-3a) does: the card and the text box may shrink (`min-w-0`), the text is cut (`truncate`) and the
 * time and case number never shrink away (`shrink-0`).
 */
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth-client', () => ({
  authClient: { getSession: () => Promise.resolve({ data: { user: { name: 'Ama Test' } } }) },
}))

import { DoctorDashboardContent } from '@/features/dashboard/components/doctor-dashboard-content'
import type { DoctorStats, RecentMedicalRecord } from '@/features/dashboard/types'
import { renderWithRouter } from './_test-utils'

const STATS: DoctorStats = {
  newPatients: 0,
  signedConsentForms: 0,
  pendingMedicalRecords: 0,
  todayCheckedIn: 0,
  todayBooked: 0,
}

const LONG =
  'General oral examination — Deep cavity on the lower right first molar. Gums healthy. The tooth is tender to cold.'

const RECORD: RecentMedicalRecord = {
  id: 'stage-9',
  caseId: 'case-9',
  caseNumber: 'CASE-00009',
  stageType: 'examination',
  summary: LONG,
  visitDate: '2026-11-25',
  createdAt: '2026-11-25T11:35:00.000Z',
  patient: { id: 'pat-9', name: 'Esi Appiah', profileImage: null },
  doctor: { id: 'u-1', user: { name: 'Kofi Doctor' } },
}

async function mountRow() {
  renderWithRouter(
    <DoctorDashboardContent
      stats={STATS}
      upcomingAppointments={[]}
      recentMedicalRecords={[RECORD]}
    />
  )
  const line = await screen.findByText(/General oral examination/)
  const row = line.closest('a') as HTMLElement
  return { line, row }
}

describe('Recent Medical Records: a long line stays inside its card', () => {
  it('the line is cut with an ellipsis, not left to run out of the row', async () => {
    const { line } = await mountRow()

    expect(line.className).toContain('truncate')
  })

  it('the box that holds the patient and the line may shrink below the line’s width', async () => {
    const { line } = await mountRow()

    // paragraph -> the box with the name and the line -> the box that also holds the avatar
    const textBox = line.parentElement as HTMLElement
    const avatarAndText = textBox.parentElement as HTMLElement
    expect(textBox.className).toContain('min-w-0')
    expect(avatarAndText.className).toContain('min-w-0')
  })

  it('the time and the case number never shrink away', async () => {
    const { row } = await mountRow()

    const right = row.lastElementChild as HTMLElement
    expect(right.textContent).toContain('CASE-00009')
    expect(right.className).toContain('shrink-0')
  })

  it('the card, a grid item, may be narrower than the line it holds', async () => {
    const { row } = await mountRow()

    // row -> its list -> the card's content -> the card
    const card = row.parentElement?.closest('.rounded-lg.border') as HTMLElement
    expect(card).toBeTruthy()
    expect(card.textContent).toContain('Recent Medical Records')
    expect(card.className).toContain('min-w-0')
  })
})

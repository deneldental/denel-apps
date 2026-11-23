/**
 * Task 8.18 (P2-128) — why the server clears a patient's old Yes when a visit is really moved.
 *
 * The Overview's "unconfirmed tomorrow" list (`fetchActionItems`) is the visits of tomorrow whose status is
 * `scheduled` or `rescheduled` and whose answer on the reminder link is not Yes. A visit the patient had
 * confirmed and reception then MOVED is `rescheduled` and still carried the old Yes, so it was left off the
 * list although the new time was never confirmed. The server now clears the answer in the same write as the
 * move (tests/integration/visit-move-rearm.test.ts), and this list lists the moved visit again.
 *
 * The read is stubbed with the three answers `fetchActionItems` asks for; the filter is the real one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import { fetchActionItems } from '@/features/dashboard/hooks/use-action-items'
import { api } from '@/lib/api-client'

afterEach(() => vi.clearAllMocks())

/** One visit of tomorrow as `GET /api/appointments` lists it. */
const visit = (id: string, status: string, confirmationResponse: string | null) => ({
  id,
  date: '2026-11-15T09:00:00.000Z',
  status,
  confirmationResponse,
  patient: { id: `pat-${id}`, name: `Patient ${id}`, phone: null },
})

function answerWith(visits: ReturnType<typeof visit>[]) {
  vi.mocked(api.get).mockImplementation((async (path: string) => {
    if (path.startsWith('/api/appointments')) return { success: true, data: visits }
    return { success: true, data: [] }
  }) as never)
}

const unconfirmedIds = async () => (await fetchActionItems(false)).unconfirmedAppts.map((a) => a.id)

describe('the unconfirmed visits of tomorrow', () => {
  it('lists a moved visit that has no answer, and not one the patient confirmed', async () => {
    answerWith([
      visit('moved-no-answer', 'rescheduled', null),
      visit('moved-old-yes', 'rescheduled', 'yes'),
    ])

    // The old Yes would have kept the moved visit off the list; once the server clears it, it is listed.
    expect(await unconfirmedIds()).toEqual(['moved-no-answer'])
  })

  it('lists a scheduled visit with no answer or a No, and leaves out a Yes and every other status', async () => {
    answerWith([
      visit('scheduled-none', 'scheduled', null),
      visit('scheduled-no', 'scheduled', 'no'),
      visit('scheduled-yes', 'scheduled', 'yes'),
      visit('confirmed', 'confirmed', null),
      visit('checked-in', 'checked_in', null),
      visit('cancelled', 'cancelled', null),
    ])

    expect(await unconfirmedIds()).toEqual(['scheduled-none', 'scheduled-no'])
  })

  it('asks for tomorrow’s visits only', async () => {
    answerWith([])

    await fetchActionItems(false)

    const asked = vi.mocked(api.get).mock.calls.map(([path]) => String(path))
    const visits = asked.find((path) => path.startsWith('/api/appointments'))
    expect(visits).toMatch(/\?from=.+&to=.+/)
  })
})

/**
 * Task 8.20-B3 — the patient record page when the server answers 404.
 *
 * An archived patient is visible only to an Administrator: for anyone else every patient route answers
 * `404 { error: 'Patient not found' }`, the same answer as for a record that is not there. The page used to
 * leave for the list without a word on ANY error. A 404 now says so, in one neutral sentence that does not
 * tell the person whether the patient is archived ("may have been"), with a way back to Patient Records.
 * Every other failure keeps going back to the list, as it did.
 *
 * The page decides on the HTTP status the client saw, never on the words of the error, so these tests run
 * the page, its read, `useApiQuery` and the real client, and stub only `fetch` (the style of
 * payment-plan-detail-forbidden.test.tsx).
 *
 * Fix round 1 (review M-2, M-3): an administrator sees archived patients, so for an administrator a 404 means
 * the record does not exist, and the second sentence says so instead of "may have been archived"; and the state
 * is a page of its own for assistive technology: its title is the page's level-1 heading and focus moves into
 * it when it appears (the row or link the person clicked has unmounted, so focus would fall to the body).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Who is signed in: someone who is not an administrator unless a test says otherwise.
const session = vi.hoisted(() => ({ isAdmin: false }))
vi.mock('@/shared/hooks/use-permissions', () => ({
  usePermissions: () => ({ isLoading: false, isAdmin: session.isAdmin, hasPermission: () => true }),
}))
// The record itself is heavy and not under test: a stand-in that names the patient it was given.
vi.mock('@/features/patients/components/patient-detail-content', () => ({
  PatientDetailContent: ({ patient }: { patient: { name: string } }) => (
    <div>Record of {patient.name}</div>
  ),
}))

import PatientPage from '@/features/patients/pages/detail'
import { queryKeys } from '@/lib/query-keys'
import { renderWithRouter } from './_test-utils'

const NOT_AVAILABLE = 'This patient record is not available.'
const ASK_AN_ADMINISTRATOR = 'It may have been archived; ask an administrator.'
const NOT_THERE_FOR_AN_ADMINISTRATOR =
  'It may have been permanently deleted, or the link may be wrong.'
const LIST = 'Patient Records list'

const fetchMock = vi.fn()

/** The server answers every request with this status and body (an object is sent as JSON, a string as it is). */
function serverAnswers(status: number, body?: unknown) {
  fetchMock.mockImplementation(async () => {
    const text = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body)
    return new Response(text, { status })
  })
}

function renderPage() {
  return renderWithRouter(
    <Routes>
      <Route path="/patients/:id" element={<PatientPage />} />
      <Route path="/patients" element={<div>{LIST}</div>} />
    </Routes>,
    { initialRoute: '/patients/p-1' }
  )
}

/** One answer, for `mockImplementationOnce` (a sequence of answers to one page). */
const answer = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status })

/**
 * The page under a client set the way the app's is (`retry: 1`, app/providers.tsx), with no wait before the
 * retry, so a retry costs no real time. `renderWithRouter`'s client never retries, which is right for every
 * other test here and cannot show whether a failure was asked for twice.
 */
function renderPageWithAppRetry() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, retryDelay: 0, gcTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/patients/p-1']}>
        <Routes>
          <Route path="/patients/:id" element={<PatientPage />} />
          <Route path="/patients" element={<div>{LIST}</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  session.isAdmin = false
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a record the server answers 404', () => {
  it('says it is not available and offers the way back; the button goes to Patient Records', async () => {
    serverAnswers(404, { error: 'Patient not found' })
    const user = userEvent.setup()

    renderPage()

    expect(await screen.findByText(NOT_AVAILABLE)).toBeInTheDocument()
    expect(screen.getByText(ASK_AN_ADMINISTRATOR)).toBeInTheDocument()
    expect(screen.queryByText(NOT_THERE_FOR_AN_ADMINISTRATOR)).not.toBeInTheDocument()
    // The page stays: it no longer leaves for the list on its own.
    expect(screen.queryByText(LIST)).not.toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Back to Patient Records' }))

    expect(await screen.findByText(LIST)).toBeInTheDocument()
  })

  // The status is the signal, not the sentence: any 404 is the same state, whatever it says or if it says
  // nothing (a proxy's page, an empty answer).
  it.each([
    ['a 404 whose body says something else', 404, { error: 'No such thing here' }],
    ['a 404 with no body at all', 404, undefined],
    ['a 404 from a proxy, a page that is not JSON', 404, '<html>404 Not Found</html>'],
  ])('%s is the same state', async (_name, status, body) => {
    serverAnswers(status, body)

    renderPage()

    expect(await screen.findByText(NOT_AVAILABLE)).toBeInTheDocument()
    expect(screen.queryByText(LIST)).not.toBeInTheDocument()
  })

  // Review M-2: an administrator sees archived patients, so for them "may have been archived; ask an
  // administrator" is untrue and circular: a 404 means the record is not there.
  it('an administrator is told the record may be gone, not that it may be archived', async () => {
    session.isAdmin = true
    serverAnswers(404, { error: 'Patient not found' })

    renderPage()

    // The same title for both…
    expect(await screen.findByText(NOT_AVAILABLE)).toBeInTheDocument()
    // …and, for the administrator, the payment-plan page's kind of second sentence, never the owner's one.
    expect(screen.getByText(NOT_THERE_FOR_AN_ADMINISTRATOR)).toBeInTheDocument()
    expect(screen.queryByText(ASK_AN_ADMINISTRATOR)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to Patient Records' })).toBeInTheDocument()
  })

  // Review M-3 (a): the title is the level-1 heading of the route, so assistive technology has a page.
  it('the title is the level-1 heading of the state', async () => {
    serverAnswers(404, { error: 'Patient not found' })

    renderPage()

    expect(
      await screen.findByRole('heading', { level: 1, name: NOT_AVAILABLE })
    ).toBeInTheDocument()
  })

  // Review M-3 (b): the row or link the person clicked has unmounted, so focus would fall to the body and
  // nothing would be announced. The state's container takes focus when it appears (tabIndex -1, no ring).
  it('focus moves into the state when it appears', async () => {
    serverAnswers(404, { error: 'Patient not found' })

    renderPage()

    const heading = await screen.findByRole('heading', { level: 1, name: NOT_AVAILABLE })
    const container = heading.closest('[tabindex="-1"]')
    expect(container).not.toBeNull()
    expect(document.activeElement).toBe(container)
    // Focus is moved by the program, not asked for by the person: the container draws no focus ring.
    expect(container?.className.split(/\s+/)).toContain('outline-none')
  })

  // A re-render must never pull focus back: the ref that focuses has a stable identity (a function made
  // inside the component would be a new one on every render and would run again). The person tabs to the
  // button, the page re-renders (a new address on the same route), and focus stays on the button.
  it('a re-render does not pull focus back to the container', async () => {
    serverAnswers(404, { error: 'Patient not found' })
    const user = userEvent.setup()
    let goTo: (to: string) => void = () => {}
    function GrabNavigate() {
      goTo = useNavigate()
      return null
    }
    renderWithRouter(
      <>
        <GrabNavigate />
        <Routes>
          <Route path="/patients/:id" element={<PatientPage />} />
          <Route path="/patients" element={<div>{LIST}</div>} />
        </Routes>
      </>,
      { initialRoute: '/patients/p-1' }
    )
    await screen.findByRole('heading', { level: 1, name: NOT_AVAILABLE })
    await user.tab()
    const button = screen.getByRole('button', { name: 'Back to Patient Records' })
    expect(document.activeElement).toBe(button)

    act(() => goTo('/patients/p-1?again=1'))

    expect(screen.getByRole('heading', { level: 1, name: NOT_AVAILABLE })).toBeInTheDocument()
    expect(document.activeElement).toBe(button)
  })
})

describe('every other failure keeps going back to the list', () => {
  // …including a 500 that SAYS "not found": the words are not the signal.
  it.each([
    ['a 500 that says "Patient not found"', 500, { error: 'Patient not found' }],
    ['a 500', 500, { error: 'Failed to fetch patient' }],
    ['a 403', 403, { error: 'Unauthorized' }],
    ['a 400', 400, { error: 'Invalid patient id' }],
    ['a 502 with no body', 502, undefined],
  ])('%s', async (_name, status, body) => {
    serverAnswers(status, body)

    renderPage()

    expect(await screen.findByText(LIST)).toBeInTheDocument()
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
  })

  it('a request that fails outright (no answer at all)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockRejectedValue(new Error('Network down'))

    renderPage()

    expect(await screen.findByText(LIST)).toBeInTheDocument()
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
  })
})

// Follow-up 1: asking again cannot make a record that is not there appear, so a 404 is not retried (the state
// shows at once instead of after the app's one retry), while every other failure keeps the app's own retry.
describe('under the retry the app sets (one retry)', () => {
  it('a 404 is asked for once, and the state shows', async () => {
    serverAnswers(404, { error: 'Patient not found' })

    renderPageWithAppRetry()

    expect(await screen.findByText(NOT_AVAILABLE)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('any other failure keeps the app’s retry: a 500 is asked for twice, then the page goes back to the list', async () => {
    serverAnswers(500, { error: 'Failed to fetch patient' })

    renderPageWithAppRetry()

    expect(await screen.findByText(LIST)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
  })

  it('a failure that succeeds on the retry shows the record', async () => {
    fetchMock
      .mockImplementationOnce(answer(500, { error: 'Failed to fetch patient' }))
      .mockImplementationOnce(
        answer(200, { success: true, data: { id: 'p-1', name: 'Ama Mensah' } })
      )

    renderPageWithAppRetry()

    expect(await screen.findByText('Record of Ama Mensah')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('a record that loads, and one that stops loading', () => {
  it('a record that loads is shown, with no neutral state and no way out', async () => {
    serverAnswers(200, { success: true, data: { id: 'p-1', name: 'Ama Mensah' } })

    renderPage()

    expect(await screen.findByText('Record of Ama Mensah')).toBeInTheDocument()
    expect(screen.queryByText(NOT_AVAILABLE)).not.toBeInTheDocument()
    expect(screen.queryByText(LIST)).not.toBeInTheDocument()
  })

  // An administrator archives the patient while a receptionist has the record open: the next read answers
  // 404 and the open record gives way to the same sentence (the record's data is still in the cache).
  it('an open record gives way to the same state when the next read answers 404', async () => {
    serverAnswers(200, { success: true, data: { id: 'p-1', name: 'Ama Mensah' } })
    const { queryClient } = renderPage()
    expect(await screen.findByText('Record of Ama Mensah')).toBeInTheDocument()

    serverAnswers(404, { error: 'Patient not found' })
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.patients.detail('p-1') })
    })

    expect(await screen.findByText(NOT_AVAILABLE)).toBeInTheDocument()
    expect(screen.queryByText('Record of Ama Mensah')).not.toBeInTheDocument()
    expect(screen.queryByText(LIST)).not.toBeInTheDocument()
  })
})

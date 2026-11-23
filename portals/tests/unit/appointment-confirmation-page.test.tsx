/**
 * The page behind the reminder link (Task 8.9: P2-03, P2-06).
 *
 * A patient opens `/c/<token>` from the SMS. The page was written for an API that named the patient
 * and the doctor, and the API was changed to leave every name out (the endpoint needs no sign-in), so
 * the page read `undefined`: "Hi !" and "You have an appointment with your doctor", under a wallet icon
 * that has nothing to do with a dental clinic. The endpoint now answers with the reader's FIRST name,
 * the doctor and — for a child — the child's first name (nothing else: a test on the server pins the
 * fields), and the page says them, under the clinic's own logo as the sidebar draws it.
 */
import markUrl from '@denel/assets/logo-icon.svg'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ branding: {} as Record<string, unknown> }))

vi.mock('@/lib/branding-context', () => ({ useBranding: () => state.branding }))

import AppointmentConfirmPage from '@/features/appointment-confirmation/pages'

const ICON = 'https://pub-test.r2.dev/SYS/branding/logo-icon.png'

/** What the server answers for an ordinary adult's link. */
const ADULT = {
  date: '2099-11-03T12:00:00.000Z',
  currentResponse: null,
  alreadyActed: false,
  greetingName: 'Ama',
  aboutName: null,
  doctorName: 'Dr. Mathias Elorm',
}

function answer(data: Record<string, unknown>) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ success: true, data }),
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function mount() {
  return render(
    <MemoryRouter initialEntries={['/c/tok-1']}>
      <Routes>
        <Route path="/c/:token" element={<AppointmentConfirmPage />} />
      </Routes>
    </MemoryRouter>
  )
}

/** The page's `<h1>` once it has loaded. */
const heading = () => screen.findByRole('heading', { level: 1 })

beforeEach(() => {
  state.branding = { name: 'Smile Dental Clinic', shortName: 'Smile Dental', logoIconUrl: null }
})
afterEach(() => vi.unstubAllGlobals())

describe('the confirmation page', () => {
  it('greets by name; never "Hi !"; shows the logo image, not the wallet; names the doctor only when known', async () => {
    answer(ADULT)
    const { container, unmount } = mount()

    // The reader by first name, and never the old "Hi !" that an unfilled name made.
    expect(await heading()).toHaveTextContent('Hello Ama!')
    expect(document.body.textContent).not.toMatch(/Hi\s*!/)
    // The clinic's mark where the wallet icon was.
    expect(container.querySelector('.lucide-wallet')).toBeNull()
    const logo = container.querySelector('img') as HTMLImageElement
    expect(logo.getAttribute('src')).toBe(markUrl)
    // The doctor, whole, when the server named one.
    expect(screen.getByText(/You have an appointment/).textContent).toBe(
      'You have an appointment with Dr. Mathias Elorm on'
    )
    unmount()

    // No doctor: no "with", and no "your doctor" made up in its place.
    answer({ ...ADULT, doctorName: null })
    mount()
    await heading()
    expect(screen.getByText(/You have an appointment/).textContent).toBe(
      'You have an appointment on'
    )
    expect(document.body.textContent).not.toContain('your doctor')
  })

  it('with no name to greet it says "Hello!" — never "Hi !"', async () => {
    answer({ ...ADULT, greetingName: null })
    mount()

    const h1 = await heading()
    expect(h1.textContent).toBe('Hello!')
    expect(document.body.textContent).not.toMatch(/Hi\s*!/)
  })

  it('for a child it greets the guardian and says whose appointment it is, by first name', async () => {
    answer({ ...ADULT, greetingName: 'Abena', aboutName: 'Kojo' })
    mount()

    expect(await heading()).toHaveTextContent('Hello Abena!')
    expect(screen.getByText(/The appointment for Kojo/).textContent).toBe(
      'The appointment for Kojo with Dr. Mathias Elorm on'
    )
    expect(document.body.textContent).not.toContain('You have an appointment')
  })

  it('shows the logo the clinic uploaded when there is one', async () => {
    state.branding = { ...state.branding, logoIconUrl: ICON }
    answer(ADULT)
    const { container } = mount()

    await heading()
    expect((container.querySelector('img') as HTMLImageElement).getAttribute('src')).toBe(ICON)
    expect(container.querySelector('.lucide-wallet')).toBeNull()
  })

  it('names the clinic', async () => {
    answer(ADULT)
    mount()

    await heading()
    expect(screen.getByText('Smile Dental Clinic')).toBeInTheDocument()
  })

  it('asks for the link it was opened with, and shows the date', async () => {
    const fetchMock = answer(ADULT)
    mount()

    await heading()
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      '/api/appointment-workflow/public/confirm/tok-1'
    )
    expect(screen.getByText(/Tuesday, Nov 3, 2099/)).toBeInTheDocument()
  })

  it('says a link that can no longer act cannot be answered', async () => {
    answer({ ...ADULT, alreadyActed: true })
    mount()

    await heading()
    expect(screen.getByText(/can no longer be changed from this link/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })

  // Task 8.18 (P2-89): once the link can no longer act the server names no one (the reader, the child and
  // the doctor are all null). The page must still read as a sentence: no "Hi !", no "with null", no empty
  // brackets, and no way to answer.
  it.each([
    null,
    'yes',
    'no',
  ] as const)('a spent link that names no one reads sensibly (answer on record: %s)', async (currentResponse) => {
    answer({
      ...ADULT,
      alreadyActed: true,
      currentResponse,
      greetingName: null,
      aboutName: null,
      doctorName: null,
    })
    mount()

    const h1 = await heading()
    expect(h1.textContent).toBe('Hello!')
    // A visit that is over, cancelled or begun is not one the reader "has": the page speaks of it as hers.
    expect(screen.getByText(/Your appointment on/).textContent).toBe('Your appointment on')
    expect(document.body.textContent).not.toContain('You have an appointment')
    expect(screen.getByText(/Tuesday, Nov 3, 2099/)).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/Hi\s*!|null|undefined|\(\s*\)| with /)
    // It says plainly that nothing can be done, and offers nothing to press.
    expect(screen.getByText(/can no longer be changed from this link/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    expect(screen.queryByText(/You previously responded/)).not.toBeInTheDocument()
  })

  it('Confirm sends yes, and the page says thank you', async () => {
    const fetchMock = answer(ADULT)
    mount()
    await heading()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const [, init] = fetchMock.mock.calls[1]
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ response: 'yes' })
    expect(await screen.findByText('Thank you for confirming!')).toBeInTheDocument()
  })

  it('an unknown link says so, in the clinic’s words', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        json: async () => ({ error: 'Link not found or expired' }),
      }))
    )
    mount()

    expect(await screen.findByText('Link unavailable')).toBeInTheDocument()
    expect(screen.getByText('Link not found or expired')).toBeInTheDocument()
  })
})

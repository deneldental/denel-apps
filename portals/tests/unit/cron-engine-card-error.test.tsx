/**
 * Integrations → Cron engine → Registered jobs. A failed run's message can be
 * enormous (a failed query including its parameters). Shown whole, that one
 * unbroken string stretched the table past the screen and pushed the Run
 * buttons out of view — the page must show only a short preview.
 *
 * The Run button (walk problem P1-15) used to answer only "Run failed". It now
 * says what happened: the job's own reason when it failed, "already running"
 * when it was, and so on — and it no longer presents a secret as the key to
 * manual runs (they use the admin's sign-in).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { CronEngineConfigCard } from '@/features/integrations/components/cron-engine-config-card'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const LONG_ERROR = `Failed query: insert into "clinic_settings" ${'A'.repeat(900)}`

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({
    success: true,
    data: {
      config: { nodeCronEnabled: true, qstashEnabled: false, internalSecretMasked: '••••1234' },
      jobs: [
        {
          id: 'backup-daily',
          description: 'Daily database backup.',
          cron: '0 18 * * *',
          lastRun: {
            startedAt: '2026-09-26T22:01:37.864Z',
            source: 'manual',
            status: 'failed',
            errorMessage: LONG_ERROR,
          },
          nextRuns: [],
        },
      ],
    },
  })
})
afterEach(() => vi.clearAllMocks())

describe('Timed tasks with a huge failure message', () => {
  it('shows a short preview of the error, never the whole message', async () => {
    renderWithRouter(<CronEngineConfigCard />)

    const preview = await screen.findByText(/^Failed query:/)
    expect(preview.textContent?.length ?? 0).toBeLessThanOrEqual(240)
    expect(preview.textContent?.endsWith('…')).toBe(true)
    expect(screen.queryByText(LONG_ERROR)).not.toBeInTheDocument()
  })

  it('still offers the Run button on that row', async () => {
    renderWithRouter(<CronEngineConfigCard />)

    expect(await screen.findByRole('button', { name: /run/i })).toBeInTheDocument()
  })
})

describe('the Run button', () => {
  async function pressRun() {
    renderWithRouter(<CronEngineConfigCard />)
    fireEvent.click(await screen.findByRole('button', { name: /run/i }))
    // Run asks first (UX-8); these tests are about what happens once it is confirmed.
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Run now' })
    )
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  }

  it('asks the backend to run the job, with the admin’s own sign-in and no secret', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { status: 'success', summary: 'ok' },
    })

    await pressRun()

    const [path, body] = vi.mocked(api.post).mock.calls[0]
    expect(path).toBe('/api/integrations/cron-engine/run/backup-daily')
    expect(body).toEqual({})
  })

  it('a failed Run shows the reason in the toast', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: 'pg_dump: could not connect to server',
      data: { status: 'failed' },
    })

    await pressRun()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'backup-daily failed: pg_dump: could not connect to server'
      )
    )
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('a Run that worked says so', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { status: 'success', summary: 'removed 3 codes' },
    })

    await pressRun()

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('backup-daily: removed 3 codes'))
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('a job that is already running says to try again', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: 'This job is already running.',
      data: { status: 'skipped_locked' },
    })

    await pressRun()

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'backup-daily is already running — try again in a moment.'
      )
    )
  })

  it('refreshes the jobs table after a run, so the new last-run row shows', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: false,
      error: 'boom',
      data: { status: 'failed' },
    })

    await pressRun()

    // The status was read once to draw the table, and once more after the run.
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2))
  })
})

// Fix batch F1, UX-8: "Run" fired the job at once. The jobs include the one that sends due reminders
// and birthday texts, the one that texts staff about lateness and the one that purges audit rows,
// and real sending is on: a curious click sent real messages.
describe('the Run button asks first (UX-8)', () => {
  async function pressRunOnly() {
    renderWithRouter(<CronEngineConfigCard />)
    fireEvent.click(await screen.findByRole('button', { name: 'Run backup-daily' }))
    return screen.findByRole('dialog')
  }

  it('asks per job, with its description, and runs nothing until it is confirmed', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { status: 'success', summary: 'ok' },
    })
    const dialog = await pressRunOnly()

    expect(dialog).toHaveTextContent('Run backup-daily now?')
    expect(dialog).toHaveTextContent(
      'Daily database backup. This runs it once, immediately; texts and emails go to real people.'
    )
    expect(api.post).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
    expect(vi.mocked(api.post).mock.calls[0][0]).toBe(
      '/api/integrations/cron-engine/run/backup-daily'
    )
  })

  it('Cancel runs nothing', async () => {
    const dialog = await pressRunOnly()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.post).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('no longer invites casual use', async () => {
    renderWithRouter(<CronEngineConfigCard />)
    await screen.findByRole('button', { name: 'Run backup-daily' })

    expect(document.body).not.toHaveTextContent(/useful for sanity-checking/i)
    expect(document.body).toHaveTextContent('Run asks first')
  })
})

describe('the manual-run line', () => {
  it('says a run uses the sign-in, and no longer shows a secret', async () => {
    renderWithRouter(<CronEngineConfigCard />)

    expect(await screen.findByText('Run now uses your own sign-in.')).toBeInTheDocument()
    expect(screen.queryByText(/internal secret/i)).not.toBeInTheDocument()
    expect(screen.queryByText('••••1234')).not.toBeInTheDocument()
  })
})

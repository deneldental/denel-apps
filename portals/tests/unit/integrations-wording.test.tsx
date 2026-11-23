/**
 * Integrations → Scheduled jobs and Hubtel: plain sentences (fix batch F2b, UX-24, UX-22, UX-25).
 *
 * The cron page described itself in the scheduler's own words ("node-cron runs in-process … QStash
 * runs externally … the Redis lock prevents double-firing"), and Hubtel's said saved keys "override
 * the env-var configuration". A clinic owner does not know those words, and the two switches had no
 * name a screen reader could read. Now: "Scheduled jobs", "Built-in scheduler" and "External
 * scheduler", "replaces the server setting", "emails" (one spelling), and error text in the readable
 * colour.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { toast } from 'sonner'
import { CronEngineConfigCard } from '@/features/integrations/components/cron-engine-config-card'
import { HubtelConfigCard } from '@/features/integrations/components/hubtel-config-card'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const get = vi.mocked(api.get)
const put = vi.mocked(api.put)

/** Words a clinic owner would not use. Whole words, any case. */
const JARGON = ['node-cron', 'in-process', 'redis', 'env', 'env-var', 'cron']
const jargonIn = (text: string) =>
  (text.toLowerCase().match(/[a-z-]+/g) ?? []).filter((word) => JARGON.includes(word))

function serveCron(over: Record<string, unknown> = {}) {
  get.mockResolvedValue({
    success: true,
    data: {
      config: { nodeCronEnabled: true, qstashEnabled: false, internalSecretMasked: '••••1234' },
      jobs: [
        {
          id: 'scheduler-tick',
          description: 'Sends due reminders and birthday texts.',
          cron: '*/15 * * * *',
          lastRun: null,
          nextRuns: [],
        },
      ],
      ...over,
    },
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  serveCron()
})
afterEach(() => vi.clearAllMocks())

describe('Scheduled jobs — the settings card', () => {
  it('is called "Scheduled jobs" and says what it is in the clinic’s words', async () => {
    renderWithRouter(<CronEngineConfigCard />)

    expect(await screen.findByText('Scheduled jobs')).toBeInTheDocument()
    expect(
      screen.getByText(
        "The clinic's timed tasks, such as sending reminders, run on their own schedule. This page shows when each last ran and lets you run one now. Ask your technical contact before changing the two switches below."
      )
    ).toBeInTheDocument()
    expect(screen.queryByText('Cron Engine')).toBeNull()
  })

  it('the two switches have names a person can read, and no scheduler jargon', async () => {
    renderWithRouter(<CronEngineConfigCard />)

    const builtIn = await screen.findByRole('switch', { name: 'Built-in scheduler' })
    const external = screen.getByRole('switch', { name: 'External scheduler' })
    expect(builtIn).toBeChecked()
    expect(external).not.toBeChecked()
    // Each points at its own hint.
    expect(builtIn).toHaveAccessibleDescription(
      "Runs the timed tasks from the clinic's own server. Leave it on unless your technical contact says otherwise."
    )
    expect(external).toHaveAccessibleDescription(
      'Runs the timed tasks from an outside service (Upstash QStash), for setups with more than one server. Needs an Upstash account.'
    )
    const card = builtIn.closest('[class*="rounded-lg"]') as HTMLElement
    expect(jargonIn(card.textContent ?? '')).toEqual([])
  })

  it('turning one on says so in the same words', async () => {
    put.mockResolvedValue({ success: true, data: {} })
    renderWithRouter(<CronEngineConfigCard />)

    fireEvent.click(await screen.findByRole('switch', { name: 'External scheduler' }))

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'External scheduler turned on. Its schedules are being set up.'
      )
    )
  })

  it('turning the built-in one off says so in the same words', async () => {
    put.mockResolvedValue({ success: true, data: {} })
    renderWithRouter(<CronEngineConfigCard />)

    fireEvent.click(await screen.findByRole('switch', { name: 'Built-in scheduler' }))

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Built-in scheduler turned off'))
  })

  it('the list of tasks is "Timed tasks", and a run is asked about with "emails" spelt one way', async () => {
    renderWithRouter(<CronEngineConfigCard />)

    expect(await screen.findByText('Timed tasks')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Run scheduler-tick' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent(
      'Sends due reminders and birthday texts. This runs it once, immediately; texts and emails go to real people.'
    )
    expect(document.body.textContent).not.toMatch(/e-mail/i)
    expect(within(dialog).getByRole('button', { name: 'Run now' })).toBeInTheDocument()
  })

  it('a scheduler that could not start is said plainly, in the readable error colour', async () => {
    serveCron({
      config: {
        nodeCronEnabled: true,
        qstashEnabled: false,
        internalSecretMasked: '',
        bootError: 'connect ECONNREFUSED',
      },
    })
    renderWithRouter(<CronEngineConfigCard />)

    const note = await screen.findByText(/The scheduler could not start/)
    expect(note).toHaveTextContent(
      'The scheduler could not start. Tell your technical contact: connect ECONNREFUSED'
    )
    expect(note).toHaveClass('text-destructive-text')
    expect(note).not.toHaveClass('text-destructive')
  })

  it('a card that could not load says so plainly, in the readable error colour', async () => {
    get.mockResolvedValue({ success: false, error: 'Request failed (500)' })
    renderWithRouter(<CronEngineConfigCard />)

    const note = await screen.findByText('Could not load the scheduler settings.')
    expect(note).toHaveClass('text-destructive-text')
  })
})

describe('Hubtel — plain sentences', () => {
  beforeEach(() => {
    get.mockResolvedValue({
      success: true,
      data: {
        senderId: 'Denel',
        hasClientId: true,
        hasClientSecret: true,
        clientIdMasked: '••••t-id',
        clientSecretMasked: '••••cret',
      },
    })
  })

  it('says saved details replace the server setting, never "override the env-var configuration"', async () => {
    renderWithRouter(<HubtelConfigCard />)

    expect(
      await screen.findByText(
        'Your Hubtel account details for sending text messages. Once saved, they replace the server setting for every text sent. The Sender ID is the name patients see the message come from.'
      )
    ).toBeInTheDocument()
    expect(jargonIn(document.body.textContent ?? '')).toEqual([])
  })

  it('the sender box says how long it can be and who sees it', async () => {
    renderWithRouter(<HubtelConfigCard />)

    expect(
      await screen.findByText('At most 11 characters. Patients see it as the sender.')
    ).toBeInTheDocument()
    expect(screen.queryByText(/Max 11 chars/)).toBeNull()
  })

  it('saving says what it did, in the same words', async () => {
    put.mockResolvedValue({ success: true, data: {} })
    renderWithRouter(<HubtelConfigCard />)

    const save = await screen.findByRole('button', { name: 'Save' })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        'Hubtel saved. It replaces the server setting from the next text.'
      )
    )
  })

  it('a refused test message is in the readable error colour', async () => {
    vi.mocked(api.post).mockResolvedValue({
      success: true,
      data: { ok: false, error: 'Hubtel refused the message' },
    })
    renderWithRouter(<HubtelConfigCard />)

    fireEvent.change(await screen.findByLabelText(/send a test sms to/i), {
      target: { value: '0240000001' },
    })
    fireEvent.click(screen.getByRole('button', { name: /send test sms/i }))

    const line = await screen.findByText(/Hubtel refused the message/)
    expect(line).toHaveClass('text-destructive-text')
    expect(line).not.toHaveClass('text-destructive')
  })
})

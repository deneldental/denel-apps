/**
 * The Integrations hub (walk problem P1-05): seven tiles, and a status line that tells the truth.
 *
 * Before: 17 tiles, most of them integrations the clinic does not use; the Resend tile said "Needs
 * Config" whatever the truth, with a greyed-out Configure button for something that cannot be
 * configured on this page (e-mail is set on the server); and a status call that failed was shown as
 * "Needs Config" — a setup problem nobody had seen.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', () => ({ api: { get: vi.fn() } }))

import IntegrationsHubPage from '@/features/integrations/pages/index'
import { api } from '@/lib/api-client'
import { renderWithRouter } from './_test-utils'

const mockApiGet = vi.mocked(api.get)

/** What the backend answers for each address the six tiles read; a test overrides one. */
function healthyBackend(): Record<string, unknown> {
  return {
    '/api/integrations/hubtel': {
      success: true,
      data: { senderId: 'Denel', hasClientId: true, hasClientSecret: true },
    },
    '/api/integrations/resend': { success: true, data: { configured: true } },
    '/api/integrations/r2': {
      success: true,
      data: { bucket: 'denel-public', hasAccessKey: true, hasSecretKey: true },
    },
    '/api/integrations/neon-storage': {
      success: true,
      data: { bucket: 'db-backups', hasAccessKey: true, hasSecretKey: true },
    },
    '/api/integrations/backup': {
      success: true,
      data: { hasConnectionString: true, enabled: true },
    },
    '/api/integrations/cron-engine': {
      success: true,
      data: { config: { nodeCronEnabled: true, qstashEnabled: false }, jobs: [] },
    },
    '/api/integrations/storage-routing': {
      success: true,
      data: {
        routing: { patient_records: 'r2', staff: 'r2', system_docs: 'r2', misc: 'r2' },
        providers: [{ id: 'r2', label: 'Cloudflare R2', configured: true }],
      },
    },
  }
}

let answers: Record<string, unknown>
let broken: Set<string>

beforeEach(() => {
  answers = healthyBackend()
  broken = new Set()
  mockApiGet.mockImplementation((async (path: string) => {
    if (broken.has(path)) throw new Error('network down')
    return answers[path] ?? { success: false, error: `unexpected request ${path}` }
  }) as never)
})
afterEach(() => vi.clearAllMocks())

const tile = (id: string) => screen.getByTestId(`integration-${id}`)
const askedPaths = () => mockApiGet.mock.calls.map((call) => call[0])

async function renderHub() {
  const view = renderWithRouter(<IntegrationsHubPage />)
  // Every status starts at "Checking…"; wait for the six to settle.
  await waitFor(() => expect(screen.queryByText('Checking…')).not.toBeInTheDocument())
  return view
}

describe('Integrations hub — which tiles', () => {
  it('shows seven tiles', async () => {
    await renderHub()

    const names = screen
      .getAllByTestId(/^integration-/)
      .map((el) => within(el).getByRole('heading').textContent)
    expect(names.sort()).toEqual(
      [
        'Cloudflare R2',
        'Database Backup',
        'Hubtel SMS',
        'Neon Object Storage',
        'Resend',
        'Scheduled jobs',
        'Storage Routing',
      ].sort()
    )
  })

  it('does not show the integrations the clinic does not use', async () => {
    await renderHub()

    for (const hidden of [
      'Google Calendar',
      'Google Contacts',
      'DigitalOcean Spaces',
      'Cloudinary',
      'Upstash',
      'Hubtel Payments',
      'Paystack',
      'WhatsApp Business API',
      'Website Bookings',
      'Anviz Attendance',
      'Data Sync',
    ]) {
      expect(screen.queryByText(hidden)).not.toBeInTheDocument()
    }
  })

  it('does not ask the server about the integrations it does not show', async () => {
    await renderHub()

    expect([...new Set(askedPaths())].sort()).toEqual([
      '/api/integrations/backup',
      '/api/integrations/cron-engine',
      '/api/integrations/hubtel',
      '/api/integrations/neon-storage',
      '/api/integrations/r2',
      '/api/integrations/resend',
      '/api/integrations/storage-routing',
    ])
  })

  it('the six tiles that have a page still lead to it, and those pages are still routed', async () => {
    await renderHub()

    const links: Record<string, string> = {
      'hubtel-sms': '/integrations/hubtel',
      'cloudflare-r2': '/integrations/r2',
      'neon-storage': '/integrations/neon-storage',
      'db-backup': '/integrations/backup',
      'cron-engine': '/integrations/cron-engine',
      'storage-routing': '/integrations/storage-routing',
    }
    const routes = readFileSync(
      resolve(__dirname, '../../src/app/modules/integrations.tsx'),
      'utf8'
    )
    for (const [id, href] of Object.entries(links)) {
      expect(within(tile(id)).getByRole('link', { name: 'Configure' })).toHaveAttribute(
        'href',
        href
      )
      // The address itself must still open the page, not just the tile.
      expect(routes).toContain(`path="${href}"`)
    }
  })
})

describe('Integrations hub — the e-mail tile', () => {
  it('the email tile says Connected when the server has the key and Needs setup when it does not', async () => {
    const withKey = await renderHub()
    expect(within(tile('resend-email')).getByText('Connected')).toBeInTheDocument()
    expect(within(tile('resend-email')).queryByText('Needs setup')).not.toBeInTheDocument()
    withKey.unmount()

    answers['/api/integrations/resend'] = { success: true, data: { configured: false } }
    await renderHub()
    expect(within(tile('resend-email')).getByText('Needs setup')).toBeInTheDocument()
    expect(within(tile('resend-email')).queryByText('Connected')).not.toBeInTheDocument()
  })

  it("the email tile says Couldn't check when the call fails", async () => {
    answers['/api/integrations/resend'] = { success: false, error: 'Request failed (500)' }
    await renderHub()

    expect(within(tile('resend-email')).getByText("Couldn't check")).toBeInTheDocument()
    expect(within(tile('resend-email')).queryByText('Needs setup')).not.toBeInTheDocument()
  })

  it("says Couldn't check when the request itself breaks", async () => {
    broken.add('/api/integrations/resend')
    await renderHub()

    expect(within(tile('resend-email')).getByText("Couldn't check")).toBeInTheDocument()
  })

  it('the email tile has no greyed-out Configure button', async () => {
    await renderHub()

    const resend = within(tile('resend-email'))
    expect(resend.queryByRole('button', { name: /configure/i })).not.toBeInTheDocument()
    expect(resend.queryByRole('link', { name: /configure/i })).not.toBeInTheDocument()
    expect(resend.getByText('Set on the server. Nothing to do on this page.')).toBeInTheDocument()
  })

  // UX-24: "Set on the server" gave no next step to a clinic owner whose emails do not arrive.
  it('when the key is missing the tile says who to ask and for what', async () => {
    answers['/api/integrations/resend'] = { success: true, data: { configured: false } }
    await renderHub()

    expect(
      within(tile('resend-email')).getByText('Ask your technical contact to add the Resend key.')
    ).toBeInTheDocument()
  })
})

describe('Integrations hub — a status that could not be read', () => {
  it("a failing Hubtel check says Couldn't check, not Needs setup", async () => {
    answers['/api/integrations/hubtel'] = { success: false, error: 'Request failed (500)' }
    await renderHub()

    expect(within(tile('hubtel-sms')).getByText("Couldn't check")).toBeInTheDocument()
    expect(within(tile('hubtel-sms')).queryByText('Needs setup')).not.toBeInTheDocument()
  })

  it("a Hubtel request that breaks outright says Couldn't check too", async () => {
    broken.add('/api/integrations/hubtel')
    await renderHub()

    expect(within(tile('hubtel-sms')).getByText("Couldn't check")).toBeInTheDocument()
    expect(within(tile('hubtel-sms')).queryByText('Needs setup')).not.toBeInTheDocument()
  })

  it('a Hubtel without keys still says Needs setup — that one the page really saw', async () => {
    answers['/api/integrations/hubtel'] = {
      success: true,
      data: { senderId: '', hasClientId: false, hasClientSecret: false },
    }
    await renderHub()

    expect(within(tile('hubtel-sms')).getByText('Needs setup')).toBeInTheDocument()
  })

  it('one tile that cannot be read does not change the others', async () => {
    broken.add('/api/integrations/r2')
    await renderHub()

    expect(within(tile('cloudflare-r2')).getByText("Couldn't check")).toBeInTheDocument()
    expect(within(tile('hubtel-sms')).getByText('Connected')).toBeInTheDocument()
    expect(within(tile('resend-email')).getByText('Connected')).toBeInTheDocument()
  })
})

// Fix batch F2b, UX-24: the hub speaks plainly, in one set of status words.
describe('Integrations hub — plain words (UX-24)', () => {
  const STATUS_WORDS = new Set(['Connected', 'Needs setup', 'Off', "Couldn't check", 'Checking…'])
  // Words a clinic owner would not use. Whole words, any case.
  const JARGON = ['pg_dump', 'cron', 'node-cron', 'qstash', 'redis', 'upstash', 'webhook']
  const jargonIn = (text: string) =>
    (text.toLowerCase().match(/[a-z_-]+/g) ?? []).filter((word) => JARGON.includes(word))

  it('every tile shows one of the agreed status words, written the same way', async () => {
    await renderHub()
    for (const el of screen.getAllByTestId(/^integration-/)) {
      const badge = el.querySelector('[data-status]')
      expect(badge, el.getAttribute('data-testid') ?? '').not.toBeNull()
      expect(STATUS_WORDS.has(badge?.textContent ?? ''), badge?.textContent ?? '').toBe(true)
    }
    expect(screen.queryByText(/needs config|not connected|not set up/i)).toBeNull()
  })

  it('the scheduled-jobs tile says what it does, without scheduler jargon', async () => {
    await renderHub()
    const cron = within(tile('cron-engine'))

    expect(cron.getByRole('heading', { name: 'Scheduled jobs' })).toBeInTheDocument()
    expect(
      cron.getByText(
        "Runs the clinic's timed tasks, such as sending reminders. See when each last ran."
      )
    ).toBeInTheDocument()
  })

  it('no tile description holds a word only a developer knows', async () => {
    await renderHub()
    for (const el of screen.getAllByTestId(/^integration-/)) {
      expect(jargonIn(el.textContent ?? ''), el.getAttribute('data-testid') ?? '').toEqual([])
    }
  })

  it('the jargon check sees pg_dump, cron and QStash (so it cannot go blind)', () => {
    expect(jargonIn('Scheduled pg_dump backups run from cron through QStash.')).toEqual([
      'pg_dump',
      'cron',
      'qstash',
    ])
  })

  it('the storage warning names the providers by their display names and offers a clear next step', async () => {
    answers['/api/integrations/storage-routing'] = {
      success: true,
      data: {
        routing: { patient_records: 'do-spaces', staff: 'r2', system_docs: 'r2', misc: 'r2' },
        providers: [
          { id: 'r2', label: 'Cloudflare R2', configured: true },
          { id: 'do-spaces', label: 'DigitalOcean Spaces', configured: false },
        ],
      },
    }
    await renderHub()

    const warning = await screen.findByText(/which is not set up yet/)
    expect(screen.getByText('Storage is not fully set up')).toBeInTheDocument()
    expect(warning).toHaveTextContent(
      'Some files are set to be kept in DigitalOcean Spaces, which is not set up yet. Uploading those files will fail until it is set up.'
    )
    expect(warning.textContent).not.toMatch(/do-spaces|r2/)
    expect(screen.getByRole('link', { name: 'Open storage setup' })).toHaveAttribute(
      'href',
      '/integrations/storage-routing'
    )
    expect(screen.queryByRole('link', { name: 'Fix' })).toBeNull()
  })

  it('and when it cannot read the routing at all, it says so plainly', async () => {
    broken.add('/api/integrations/storage-routing')
    await renderHub()

    expect(
      await screen.findByText('Could not check where files are stored. Open storage setup to look.')
    ).toBeInTheDocument()
    // It did not SEE a setup problem, so it does not say there is one.
    expect(screen.getByText('Storage not checked')).toBeInTheDocument()
    expect(screen.queryByText('Storage is not fully set up')).toBeNull()
  })
})

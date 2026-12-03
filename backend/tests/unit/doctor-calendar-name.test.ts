/**
 * Task 8.22-F fix round 1 (M-9) — the name of a doctor's own Google calendar.
 *
 * `ensureDoctorCalendar` named a NEW calendar with a "Dr." rule of its own, `name.toLowerCase().startsWith('dr')`:
 * "Mr Dan" became "Dr. Mr Dan — Denel", and "Drew Mensah" was taken for a name that already carried a title and was
 * left without one. The name now goes through the one rule (`withDoctorTitle`, kept once in `@denel/utils` and
 * reached through `lib/doctor-name`), the same as the lists, the texts and the printed prescription.
 *
 * A calendar that already exists is never renamed: the name is chosen once, when Google is asked to create it.
 *
 * DB-free and network-free. The database is a stand-in for the one settings row the code reads and writes, and
 * `fetch` is a stub that answers the two Google calls and records them (the net under every test lets a test that
 * stubs `fetch` itself through). The Google calls themselves are the code's own and are only watched here.
 */
import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/config/env', () => ({
  env: { BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!' },
}))

import {
  doctorCalendarName,
  ensureDoctorCalendar,
  invalidateTokenCache,
  saveServiceAccountConfig,
} from '../../src/lib/google-service-account'

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

/** The one `clinic_settings` row the service-account code reads and writes, standing in for the database. */
function standInDatabase() {
  let stored: unknown
  return {
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => (stored === undefined ? [] : [{ value: stored }]) }),
      }),
    }),
    insert: () => ({
      values: (row: { value: unknown }) => ({
        onConflictDoUpdate: async () => {
          stored = row.value
        },
      }),
    }),
  }
}

/** What was sent to Google, in order: the address and the JSON body (none for the token exchange's form). */
const sent: Array<{ url: string; body: { summary?: string } | undefined }> = []

function stubGoogle() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const address = String(url)
      sent.push({
        url: address,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      })
      if (address.startsWith('https://oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 }))
      }
      if (address.endsWith('/calendars')) return new Response(JSON.stringify({ id: 'calendar-1' }))
      return new Response('{}')
    })
  )
}

/** Ask the real `ensureDoctorCalendar` for a calendar for a specialist of this name; return the summary it sent. */
async function summaryOfCalendarFor(name: string): Promise<string | undefined> {
  const db = standInDatabase()
  await saveServiceAccountConfig(
    db as never,
    {
      clientEmail: 'clinic@example.iam.gserviceaccount.com',
      privateKey,
      calendarId: 'clinic@group.calendar.google.com',
    },
    'user-1'
  )
  stubGoogle()
  const persist = vi.fn(async () => {})

  const id = await ensureDoctorCalendar(
    db as never,
    { id: 'specialist-1', name, gcalCalendarId: null, contactEmail: null, user: null },
    persist
  )

  expect(id).toBe('calendar-1')
  expect(persist).toHaveBeenCalledWith('specialist-1', 'calendar-1')
  return sent.find((call) => call.url.endsWith('/calendars'))?.body?.summary
}

beforeEach(() => {
  sent.length = 0
  invalidateTokenCache()
})
afterEach(() => vi.unstubAllGlobals())

describe('doctorCalendarName', () => {
  it.each([
    ['Kofi Asante', 'Dr. Kofi Asante — Denel'],
    ['Mathias Elorm', 'Dr. Mathias Elorm — Denel'],
  ])('a plain name gets "Dr.": %s', (name, calendar) => {
    expect(doctorCalendarName(name)).toBe(calendar)
  })

  it.each([
    ['Dr. Kofi Asante', 'Dr. Kofi Asante — Denel'],
    ['DR. kofi', 'DR. kofi — Denel'],
    ['Mr Dan', 'Mr Dan — Denel'],
    ['Prof. Ama Quaye', 'Prof. Ama Quaye — Denel'],
    ['Mrs Efua Mensah', 'Mrs Efua Mensah — Denel'],
  ])('a name that already carries a title keeps it, once: %s', (name, calendar) => {
    expect(doctorCalendarName(name)).toBe(calendar)
  })

  it('"Drew" is a name, not a title (the old startsWith rule left it untitled)', () => {
    expect(doctorCalendarName('Drew Mensah')).toBe('Dr. Drew Mensah — Denel')
  })

  it('spaces round the name do not reach the calendar’s name', () => {
    expect(doctorCalendarName('  Kofi Asante ')).toBe('Dr. Kofi Asante — Denel')
    expect(doctorCalendarName(' Mr Dan ')).toBe('Mr Dan — Denel')
  })
})

describe('ensureDoctorCalendar names the calendar it creates through that rule', () => {
  it('a plain name is titled', async () => {
    expect(await summaryOfCalendarFor('Kofi Asante')).toBe('Dr. Kofi Asante — Denel')
  })

  it('"Mr Dan" is not titled a second time', async () => {
    expect(await summaryOfCalendarFor('Mr Dan')).toBe('Mr Dan — Denel')
  })

  it('"Drew Mensah" is titled', async () => {
    expect(await summaryOfCalendarFor('Drew Mensah')).toBe('Dr. Drew Mensah — Denel')
  })

  it('a doctor who already has a calendar keeps it: nothing is created, so nothing is renamed', async () => {
    const db = standInDatabase()
    stubGoogle()
    const persist = vi.fn(async () => {})

    const id = await ensureDoctorCalendar(
      db as never,
      { id: 'specialist-1', name: 'Mr Dan', gcalCalendarId: 'old-calendar', contactEmail: null },
      persist
    )

    expect(id).toBe('old-calendar')
    expect(sent).toEqual([])
    expect(persist).not.toHaveBeenCalled()
  })
})

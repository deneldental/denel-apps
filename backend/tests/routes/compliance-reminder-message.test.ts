/**
 * A compliance document's own reminder message is checked when it is SAVED (final review R2-6).
 *
 * The cron sends it with `sendSMS`, whose last-line check holds back a text that still has a detail
 * nobody fills. A message typed with `{docName}` or `{clinicName}` (the dialog teaches
 * `{documentName}` and `{dateExpired}`) was stored as typed, so on every cron run it produced one
 * failed SMS-log row for the document, the document was never marked as reminded, and nobody was
 * told at save time. Recare and scheduled reminders already refuse such a text when it is saved;
 * this does the same for a document: the reminder fills `{documentName}`, `{expiry}`,
 * `{dateExpired}` (the older word for `{expiry}`) and `{daysLabel}`, whatever their capitals, and a
 * message that holds anything else is a 400 with a plain sentence and nothing is saved. A blank
 * message is fine (the shared template is used), and a PATCH that sends the stored message back
 * unchanged is never refused, so an old document can still have its notes edited.
 *
 * getCurrentUser and checkPermission are mocked; the database is a fake that records what it writes.
 */
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  stored: null as Record<string, unknown> | null,
  writes: [] as Array<{ op: string; values: Record<string, unknown> }>,
}))

vi.mock('../../src/lib/rbac')
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/db', () => ({
  getDb: vi.fn(() => ({
    query: { complianceDocuments: { findFirst: vi.fn(async () => state.stored) } },
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        state.writes.push({ op: 'insert', values })
        return { returning: async () => [{ id: 'doc-1', ...values }] }
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.writes.push({ op: 'update', values })
        return { where: () => ({ returning: async () => [{ id: 'doc-1', ...values }] }) }
      },
    }),
  })),
}))

import { checkPermission, getCurrentUser } from '../../src/lib/rbac'
import { complianceApp } from '../../src/routes/compliance'

const app = new Hono<HonoEnv>().route('/api/compliance', complianceApp)

const USER = { id: 'u-1', email: 'u@x.test', name: 'U', role: null, roleId: 'admin' }
const json = { 'content-type': 'application/json' }

const create = (reminderMessage: unknown) =>
  app.request('/api/compliance', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({
      documentName: 'Fire safety certificate',
      category: 'Safety',
      reminderEnabled: true,
      reminderMessage,
    }),
  })

const patch = (body: Record<string, unknown>) =>
  app.request('/api/compliance/doc-1', {
    method: 'PATCH',
    headers: json,
    body: JSON.stringify(body),
  })

beforeEach(() => {
  state.stored = null
  state.writes = []
  vi.mocked(getCurrentUser).mockResolvedValue(USER)
  vi.mocked(checkPermission).mockResolvedValue(true)
})
afterEach(() => vi.clearAllMocks())

const REFUSAL = (names: string, seen: string) =>
  `The reminder cannot fill ${names}, so the text would show ${seen}. Use only {documentName}, {expiry}, {dateExpired} and {daysLabel}, or leave the message blank to use the shared text.`

describe('POST /api/compliance — the reminder message is checked when saved', () => {
  it('a detail the reminder cannot fill is a 400 sentence, and nothing is saved', async () => {
    const res = await create('Please renew {docName} before {dateExpired}.')

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: REFUSAL('{docName}', '{docName} typed out as it is'),
    })
    expect(state.writes).toEqual([])
  })

  it('names every detail it cannot fill, once each, as typed', async () => {
    const res = await create('{clinicName} {documentName} {clinicName} {url}')

    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toBe(
      REFUSAL('{clinicName} and {url}', '{clinicName} and {url} typed out as they are')
    )
  })

  it.each([
    ['the registry words', '{documentName} expires {expiry} ({daysLabel}).'],
    ['the dialog’s older word', 'Heads up: {documentName} expires {dateExpired}.'],
    ['whatever their capitals', '{Documentname} expires {DATEEXPIRED}, {DaysLabel} left.'],
    ['no detail at all', 'Please renew the certificate.'],
  ])('%s is saved', async (_label, message) => {
    const res = await create(message)

    expect(res.status).toBe(200)
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0].values.reminderMessage).toBe(message)
  })

  it.each([
    ['blank', ''],
    ['spaces only', '   '],
    ['absent', undefined],
    ['null', null],
  ])('a %s message is saved (the shared template is used)', async (_label, message) => {
    const res = await create(message)

    expect(res.status).toBe(200)
    expect(state.writes).toHaveLength(1)
  })

  it('a brace group that is not a name (`{first name}`, `{{documentName}}`) is refused as typed', async () => {
    for (const message of ['Renew {first name}', 'Renew {{documentName}}']) {
      const res = await create(message)
      expect(res.status, message).toBe(400)
    }
    expect(state.writes).toEqual([])
  })
})

describe('PATCH /api/compliance/:id — only a CHANGED message is checked', () => {
  it('a new message with a detail the reminder cannot fill is a 400, and nothing is saved', async () => {
    state.stored = { id: 'doc-1', reminderMessage: 'Renew {documentName}.' }

    const res = await patch({ reminderMessage: 'Renew {docName}.' })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: REFUSAL('{docName}', '{docName} typed out as it is'),
    })
    expect(state.writes).toEqual([])
  })

  it('the stored message sent back unchanged is not refused, so the rest of the document can be edited', async () => {
    state.stored = { id: 'doc-1', reminderMessage: 'Renew {docName}.' }

    const res = await patch({
      reminderMessage: 'Renew {docName}.',
      notes: 'Moved to the new cabinet',
    })

    expect(res.status).toBe(200)
    expect(state.writes).toHaveLength(1)
    expect(state.writes[0].values).toMatchObject({ notes: 'Moved to the new cabinet' })
  })

  it('a patch with no message at all reads nothing and checks nothing', async () => {
    state.stored = { id: 'doc-1', reminderMessage: 'Renew {docName}.' }

    const res = await patch({ notes: 'Moved to the new cabinet' })

    expect(res.status).toBe(200)
  })

  it('clearing the message is fine', async () => {
    state.stored = { id: 'doc-1', reminderMessage: 'Renew {docName}.' }

    const res = await patch({ reminderMessage: '' })

    expect(res.status).toBe(200)
  })

  it('a fixed message is saved', async () => {
    state.stored = { id: 'doc-1', reminderMessage: 'Renew {docName}.' }

    const res = await patch({ reminderMessage: 'Renew {documentName} by {expiry}.' })

    expect(res.status).toBe(200)
    expect(state.writes[0].values.reminderMessage).toBe('Renew {documentName} by {expiry}.')
  })
})

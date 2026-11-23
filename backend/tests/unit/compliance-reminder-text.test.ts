/**
 * The compliance renewal reminder text (batch B2, 3-12).
 *
 * Every document made on the dialog was saved with a pre-filled message, so the shared template
 * ("Compliance — Renewal reminder", edited in CRM → SMS Templates) was dead for them, and the dialog
 * taught `{dateExpired}` while the registry — and the CRM editor, which refuses the dialog's word —
 * lists `{expiry}` and `{daysLabel}`. The per-document message is now filled with `renderSms` (not
 * two string replaces), in BOTH vocabularies; a blank message uses the shared template; a detail
 * nobody fills stays in the text, where the last line of defence in `sendSMS` holds the text back,
 * and the document is not marked as reminded.
 */
import { getTableName } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
  },
  validateBackendEnv: vi.fn(),
  isDevEnvironment: () => false,
  resolvedEnvironment: () => 'production',
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn() }))

import { SMS_TEMPLATE_REGISTRY, unfilledPlaceholders } from '@denel/utils'
import {
  buildComplianceReminderMessage,
  runComplianceRenewalCheck,
} from '../../src/lib/compliance-reminders'
import { sendSMS } from '../../src/lib/sms'

const NOW = new Date('2026-11-16T09:00:00Z')
const DOC = {
  documentName: 'Fire safety certificate',
  dateExpired: new Date('2026-12-31T00:30:00Z'),
}
const msg = (reminderMessage: string | null, defaultTemplate?: string) =>
  buildComplianceReminderMessage({ ...DOC, reminderMessage }, NOW, defaultTemplate)

describe('a blank message uses the shared template', () => {
  it('the shipped one when nothing is stored', () => {
    expect(msg(null)).toBe(
      'Renewal reminder: "Fire safety certificate" expires 31 Dec 2026 (45 days). Please arrange renewal.'
    )
  })

  it('the one edited in CRM → SMS Templates, when the caller passes it', () => {
    expect(msg(null, 'Hello team: {documentName} runs out on {expiry} - {daysLabel} left.')).toBe(
      'Hello team: Fire safety certificate runs out on 31 Dec 2026 - 45 days left.'
    )
  })

  it('a message of only spaces is blank too', () => {
    expect(msg('   ', 'Shared: {documentName}')).toBe('Shared: Fire safety certificate')
  })

  it('a document’s own message wins over the shared template', () => {
    expect(msg('Renew {documentName}!', 'Shared: {documentName}')).toBe(
      'Renew Fire safety certificate!'
    )
  })
})

describe('a document’s own message is filled in both vocabularies', () => {
  it('{dateExpired} — what the dialog taught', () => {
    expect(msg('Heads up: {documentName} expires {dateExpired}.')).toBe(
      'Heads up: Fire safety certificate expires 31 Dec 2026.'
    )
  })

  it('{expiry} and {daysLabel} — what the registry lists', () => {
    expect(msg('{documentName} expires {expiry} ({daysLabel}).')).toBe(
      'Fire safety certificate expires 31 Dec 2026 (45 days).'
    )
  })

  it('both at once, whatever their capitals', () => {
    expect(msg('{DocumentName} / {DATEEXPIRED} / {Expiry} / {daysLabel}')).toBe(
      'Fire safety certificate / 31 Dec 2026 / 31 Dec 2026 / 45 days'
    )
  })

  it('one pass: a document name that looks like a detail is not filled again, and $ is literal', () => {
    const text = buildComplianceReminderMessage(
      {
        documentName: 'Licence {expiry} $& Co',
        dateExpired: DOC.dateExpired,
        reminderMessage: '{documentName} ends {expiry}',
      },
      NOW
    )

    expect(text).toBe('Licence {expiry} $& Co ends 31 Dec 2026')
  })

  it('an unknown detail stays in the text — so that sendSMS holds the text back', () => {
    const text = msg('Renew {documentName} before {when}.')

    expect(text).toBe('Renew Fire safety certificate before {when}.')
    expect(unfilledPlaceholders(text)).toEqual(['when'])
  })

  it('every detail the registry lists for it is filled', () => {
    const placeholders = SMS_TEMPLATE_REGISTRY['compliance:renewal'].placeholders.map(
      (p) => `{${p.token}}`
    )

    expect(unfilledPlaceholders(msg(placeholders.join(' ')))).toEqual([])
  })
})

describe('runComplianceRenewalCheck — a text that was not sent is not marked as sent', () => {
  const DUE = {
    id: 'doc-1',
    documentName: 'Fire safety certificate',
    // 2026-12-31: inside a 3-month window on 2026-11-16, and not expired.
    dateExpired: new Date('2026-12-31T00:30:00Z'),
    reminderMonthsBefore: 3,
    reminderPhones: ['0240000001', '0240000002'],
    reminderMessage: null as string | null,
    lastReminderSentAt: null,
  }
  const stamped: Array<Record<string, unknown>> = []

  function fakeDb(doc: typeof DUE) {
    return {
      select: () => ({
        from: (table: unknown) => ({
          where: (..._args: unknown[]) => {
            const rows = getTableName(table as never) === 'compliance_documents' ? [doc] : []
            return Object.assign(Promise.resolve(rows), { limit: async () => [] })
          },
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            stamped.push(values)
          },
        }),
      }),
    } as never
  }

  beforeEach(() => {
    vi.clearAllMocks()
    stamped.length = 0
  })

  it('a sent reminder stamps the document and counts', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: true })

    const result = await runComplianceRenewalCheck(fakeDb(DUE), NOW)

    expect(result).toEqual({ sent: 1, due: 1 })
    expect(stamped).toHaveLength(1)
    expect(stamped[0]).toMatchObject({ lastReminderSentAt: NOW })
    // One text to every phone on the document.
    expect(vi.mocked(sendSMS).mock.calls[0][0].map((r) => r.phone)).toEqual([
      '0240000001',
      '0240000002',
    ])
  })

  it('a text held back for an unknown detail is retried on the next run, not stamped', async () => {
    vi.mocked(sendSMS).mockResolvedValue({
      success: false,
      error: 'The text still contains {when}; it was not sent',
      failed: [{ phone: '0240000001', error: 'The text still contains {when}; it was not sent' }],
    })

    const result = await runComplianceRenewalCheck(
      fakeDb({ ...DUE, reminderMessage: 'Renew {documentName} before {when}.' }),
      NOW
    )

    expect(result).toEqual({ sent: 0, due: 1 })
    expect(stamped).toEqual([])
  })

  it('a provider that refused the text is not stamped either', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: false, error: 'Hubtel API error' })

    const result = await runComplianceRenewalCheck(fakeDb(DUE), NOW)

    expect(result).toEqual({ sent: 0, due: 1 })
    expect(stamped).toEqual([])
  })

  it('a send that throws is not stamped (as before)', async () => {
    vi.mocked(sendSMS).mockRejectedValue(new Error('connection reset'))

    const result = await runComplianceRenewalCheck(fakeDb(DUE), NOW)

    expect(result).toEqual({ sent: 0, due: 1 })
    expect(stamped).toEqual([])
  })

  it('the shared template edited in CRM is what a blank message sends', async () => {
    vi.mocked(sendSMS).mockResolvedValue({ success: true })
    const withStored = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const name = getTableName(table as never)
            if (name === 'reminder_templates') {
              return Object.assign(Promise.resolve([]), {
                limit: async () => [{ messageTemplate: 'Edited: {documentName} / {expiry}' }],
              })
            }
            return Object.assign(Promise.resolve([DUE]), { limit: async () => [] })
          },
        }),
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    } as never

    await runComplianceRenewalCheck(withStored, NOW)

    expect(vi.mocked(sendSMS).mock.calls[0][0][0].message).toBe(
      'Edited: Fire safety certificate / 31 Dec 2026'
    )
  })
})

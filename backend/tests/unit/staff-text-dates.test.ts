/**
 * The dates in the task and compliance texts (batch B1, 3-4).
 *
 * Both wrote a date with `toLocaleDateString` and no time zone, so on a server west of Accra a task
 * due 5 Nov read "4 Nov" — and the form differed from every other text. They now write it through
 * @denel/utils like the patient texts do: the clinic's locale and zone.
 */
import { describe, expect, it, vi } from 'vitest'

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
vi.mock('../../src/lib/push', () => ({ sendPushToUsers: vi.fn(async () => undefined) }))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))

import { buildComplianceReminderMessage } from '../../src/lib/compliance-reminders'
import { formatDue } from '../../src/lib/task-notify'
import { inServerZone } from './_server-zone'

describe('a task’s due date in a text', () => {
  it('is written like the other staff texts: day and month', () => {
    expect(formatDue(new Date('2026-11-05T10:30:00Z'))).toBe(' (due 5 Nov)')
  })

  it('is the clinic’s calendar day, whatever zone the server runs in', async () => {
    await inServerZone('Etc/GMT+12', () =>
      expect(formatDue(new Date('2026-11-05T00:30:00Z'))).toBe(' (due 5 Nov)')
    )
    await inServerZone('Etc/GMT-14', () =>
      expect(formatDue(new Date('2026-11-05T23:30:00Z'))).toBe(' (due 5 Nov)')
    )
  })

  it('is nothing when the task has no due date or an unreadable one', () => {
    expect(formatDue(null)).toBe('')
    expect(formatDue(new Date('not a date'))).toBe('')
  })
})

describe('a compliance document’s expiry in a text', () => {
  const doc = {
    documentName: 'Fire safety certificate',
    dateExpired: new Date('2026-12-31T00:30:00Z'),
  }
  const now = new Date('2026-11-16T09:00:00Z')

  it('is written day, month and year in the shipped renewal text', () => {
    expect(buildComplianceReminderMessage({ ...doc, reminderMessage: null }, now)).toBe(
      'Renewal reminder: "Fire safety certificate" expires 31 Dec 2026 (45 days). Please arrange renewal.'
    )
  })

  it('is the clinic’s calendar day, whatever zone the server runs in', async () => {
    await inServerZone('Etc/GMT+12', () =>
      expect(buildComplianceReminderMessage({ ...doc, reminderMessage: null }, now)).toContain(
        'expires 31 Dec 2026'
      )
    )
  })

  it('is the same in a document’s own message', async () => {
    await inServerZone('Etc/GMT+12', () =>
      expect(
        buildComplianceReminderMessage(
          { ...doc, reminderMessage: 'Renew {documentName} by {dateExpired}.' },
          now
        )
      ).toBe('Renew Fire safety certificate by 31 Dec 2026.')
    )
  })
})

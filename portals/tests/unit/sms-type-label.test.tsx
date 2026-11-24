/**
 * Task 8.21-C (P2-170) — an SMS type is shown as a label, never as the stored slug.
 *
 * The payment-plan text now has its own log type, `payment_plan`. The SMS history table printed the stored
 * word under a `capitalize` class ("Payment_plan"), and the CRM analytics' chart used it as an axis label.
 * One map (`smsTypeLabel`) names every type a person can meet; a type it does not know reads as a plain
 * sentence.
 */
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/actions/sms', () => ({
  getSentSMSMessages: vi.fn(),
  getSMSStatus: vi.fn(),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { SMSStatusTab } from '@/features/messaging/components/sms-status-tab'
import { getSentSMSMessages } from '@/lib/actions/sms'
import { smsTypeLabel } from '@/shared/utils/sms-type-label'
import { readPortalSource, withoutComments } from './_source-scan'
import { renderWithRouter } from './_test-utils'

afterEach(() => vi.resetAllMocks())

describe('smsTypeLabel', () => {
  it('names the payment-plan type "Payment plan"', () => {
    expect(smsTypeLabel('payment_plan')).toBe('Payment plan')
  })

  it.each([
    ['payment_reminder', 'Payment reminder'],
    ['bulk', 'Bulk'],
    ['birthday', 'Birthday'],
    ['followup', 'Follow-up'],
    ['appointment', 'Appointment'],
    ['task', 'Task'],
    ['attendance', 'Attendance'],
    ['memo', 'Memo'],
    ['test', 'Test'],
  ])('names %s "%s"', (type, label) => {
    expect(smsTypeLabel(type)).toBe(label)
  })

  it('reads a type it does not know as a plain sentence, never the slug', () => {
    expect(smsTypeLabel('lab_update')).toBe('Lab update')
    expect(smsTypeLabel('recall')).toBe('Recall')
    expect(smsTypeLabel('lab_update')).not.toContain('_')
  })

  // A plain object answers `constructor` and `toString` with a function: a type is looked up as an own key only.
  it.each([
    ['constructor', 'Constructor'],
    ['toString', 'ToString'],
    ['__proto__', 'Proto'],
    ['hasOwnProperty', 'HasOwnProperty'],
  ])('reads %s as a plain word, not as a property of the map', (type, label) => {
    expect(smsTypeLabel(type)).toBe(label)
  })

  it('says a dash for a text with no type', () => {
    for (const none of [null, undefined, '', '   ']) expect(smsTypeLabel(none)).toBe('-')
  })
})

describe('the SMS history table', () => {
  const row = (id: string, type: string) => ({
    id,
    type,
    recipient: '0240000001',
    content: 'Dear Henry, a payment plan of GHS 100.00 has been set up',
    status: 'sent',
    sentAt: '2026-11-24T10:00:00.000Z',
    batchId: null,
    messageId: `m-${id}`,
    patient: { id: 'p-1', name: 'Henry Agbogba' },
  })

  it('shows "Payment plan" for a plan text, not the stored word', async () => {
    vi.mocked(getSentSMSMessages).mockResolvedValue({
      success: true,
      data: [row('1', 'payment_plan'), row('2', 'bulk'), row('3', 'payment_reminder')],
    } as never)

    renderWithRouter(<SMSStatusTab />)

    expect(await screen.findByText('Payment plan')).toBeInTheDocument()
    expect(screen.getByText('Payment reminder')).toBeInTheDocument()
    expect(screen.getByText('Bulk')).toBeInTheDocument()
    expect(screen.queryByText(/payment_plan/)).not.toBeInTheDocument()
    expect(screen.queryByText(/payment_reminder/)).not.toBeInTheDocument()
  })
})

describe('every screen that shows an SMS type goes through the map', () => {
  it.each([
    'features/messaging/components/sms-status-tab.tsx',
    'features/analytics/pages/crm.tsx',
  ])('%s', (file) => {
    const text = withoutComments(readPortalSource(file))
    expect(text).toContain('smsTypeLabel(')
  })
})

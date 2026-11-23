/**
 * Compliance → Add / Edit record → "Reminder Message" (batch B2, 3-12).
 *
 * Every new document was pre-filled with `Reminder: Your {documentName} expires on {dateExpired}.
 * Please renew soon.` and saved with it, so the shared text (CRM → SMS Templates → Compliance —
 * Renewal reminder), which the CRM page promises "applies everywhere", was never used for a document
 * made on this dialog. The box now starts empty and says that blank means the shared text; a message
 * written here still works, and the server fills `{dateExpired}` and `{expiry}` alike.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { installRadixPolyfills } from './_service-lines-kit'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/actions/compliance', () => ({
  createComplianceDocument: vi.fn(),
  updateComplianceDocument: vi.fn(),
}))
vi.mock('@/lib/actions/upload', () => ({ uploadFile: vi.fn() }))

import { ComplianceDialog } from '@/features/compliance/components/compliance-dialog'
import type { ComplianceDocument } from '@/lib/actions/compliance'
import { createComplianceDocument, updateComplianceDocument } from '@/lib/actions/compliance'
import { renderWithRouter } from './_test-utils'

const SHARED_WORDS =
  'Leave blank to use the shared text (CRM → SMS Templates → Compliance — Renewal reminder).'

const RECORD: ComplianceDocument = {
  id: 'doc-1',
  documentName: 'Fire safety certificate',
  category: 'health',
  reminderEnabled: true,
  reminderMonthsBefore: 3,
  reminderPhones: ['0240000001'],
  reminderMessage: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

beforeAll(installRadixPolyfills)
beforeEach(() => {
  vi.mocked(createComplianceDocument).mockResolvedValue({ success: true } as never)
  vi.mocked(updateComplianceDocument).mockResolvedValue({ success: true } as never)
})
afterEach(() => vi.resetAllMocks())

function mount(editRecord?: ComplianceDocument | null) {
  renderWithRouter(
    <ComplianceDialog
      open
      onOpenChange={vi.fn()}
      editRecord={editRecord}
      categories={['health']}
      onSaved={vi.fn()}
    />
  )
}

const box = () => screen.getByLabelText('Reminder Message') as HTMLTextAreaElement

describe('the Reminder Message box', () => {
  it('starts empty for a new record, and says that blank means the shared text', () => {
    mount()
    fireEvent.click(screen.getByRole('switch'))

    expect(box().value).toBe('')
    expect(screen.getByText(SHARED_WORDS, { exact: false })).toBeInTheDocument()
  })

  it('does not put the old pre-filled sentence back', () => {
    mount()
    fireEvent.click(screen.getByRole('switch'))

    expect(document.body.textContent).not.toContain('Please renew soon. ')
    expect(box().value).not.toContain('{dateExpired}')
  })

  it('an existing record with no message of its own shows an empty box, not the old default', () => {
    mount(RECORD)

    expect(box().value).toBe('')
  })

  it('an existing record with a message of its own keeps it', () => {
    mount({ ...RECORD, reminderMessage: 'Renew {documentName} before {dateExpired}.' })

    expect(box().value).toBe('Renew {documentName} before {dateExpired}.')
  })

  it('lists the details a message of its own may use', () => {
    mount(RECORD)

    const hint = document.getElementById('compliance-reminderMessage-hint') as HTMLElement
    for (const detail of ['{documentName}', '{dateExpired}', '{daysLabel}'])
      expect(hint.textContent).toContain(detail)
    expect(box()).toHaveAttribute('aria-describedby', 'compliance-reminderMessage-hint')
  })

  it('uses plain words: details, not template tokens', () => {
    mount(RECORD)

    expect(document.body.textContent).not.toMatch(/template tokens|placeholders|braces/i)
  })
})

describe('saving', () => {
  it('a blank box is saved as no message, so the shared text is used', async () => {
    mount(RECORD)

    fireEvent.click(screen.getByRole('button', { name: 'Update' }))

    await waitFor(() => expect(updateComplianceDocument).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateComplianceDocument).mock.calls[0][1]).toMatchObject({
      reminderMessage: null,
    })
  })

  it('a message written here is saved as written', async () => {
    mount(RECORD)
    fireEvent.change(box(), {
      target: { value: 'Renew {documentName} by {expiry} ({daysLabel}).' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Update' }))

    await waitFor(() => expect(updateComplianceDocument).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateComplianceDocument).mock.calls[0][1]).toMatchObject({
      reminderMessage: 'Renew {documentName} by {expiry} ({daysLabel}).',
    })
  })

  it('clearing a message of its own saves "no message"', async () => {
    mount({ ...RECORD, reminderMessage: 'Own text' })
    fireEvent.change(box(), { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: 'Update' }))

    await waitFor(() => expect(updateComplianceDocument).toHaveBeenCalledTimes(1))
    expect(vi.mocked(updateComplianceDocument).mock.calls[0][1]).toMatchObject({
      reminderMessage: null,
    })
  })
})

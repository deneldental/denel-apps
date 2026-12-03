/**
 * Task 8.22-D, D-2 (P2-213) — an invoice's status is shown as words, never as the stored slug.
 *
 * The Outstanding Invoices tab wrote `partially_paid` as "Partially_paid" (the stored word under a
 * `capitalize` class). One helper names every status a person can meet on an invoice; a status it does not
 * know (an old spelling) reads as a plain sentence, never with an underscore.
 */
import { describe, expect, it } from 'vitest'
import { invoiceStatusLabel } from '@/shared/utils/invoice-status-label'

describe('invoiceStatusLabel', () => {
  it.each([
    ['draft', 'Draft'],
    ['issued', 'Issued'],
    ['partially_paid', 'Partially paid'],
    ['paid', 'Paid'],
    ['void', 'Void'],
    ['written_off', 'Written off'],
  ])('names %s "%s"', (status, label) => {
    expect(invoiceStatusLabel(status)).toBe(label)
  })

  it('names the old spellings still on older rows as plain words', () => {
    expect(invoiceStatusLabel('pending')).toBe('Pending')
    expect(invoiceStatusLabel('partial')).toBe('Partial')
    expect(invoiceStatusLabel('overdue')).toBe('Overdue')
    expect(invoiceStatusLabel('waived')).toBe('Waived')
  })

  it('reads a status it does not know as a plain sentence, never the slug', () => {
    expect(invoiceStatusLabel('awaiting_approval')).toBe('Awaiting approval')
    expect(invoiceStatusLabel('awaiting_approval')).not.toContain('_')
  })

  it('ignores the capitals and spaces around a known status', () => {
    expect(invoiceStatusLabel(' Partially_Paid ')).toBe('Partially paid')
    expect(invoiceStatusLabel('ISSUED')).toBe('Issued')
  })

  // A plain object answers `constructor` and `toString` with a function: a status is looked up as an own key only.
  it.each([
    ['constructor', 'Constructor'],
    ['toString', 'ToString'],
    ['__proto__', 'Proto'],
  ])('reads %s as a plain word, not as a property of the map', (status, label) => {
    expect(invoiceStatusLabel(status)).toBe(label)
  })

  it('answers a dash for no status at all', () => {
    expect(invoiceStatusLabel(undefined)).toBe('—')
    expect(invoiceStatusLabel(null)).toBe('—')
    expect(invoiceStatusLabel('')).toBe('—')
  })
})

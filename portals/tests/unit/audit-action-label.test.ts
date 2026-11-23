/**
 * The audit log says an action the way a person would (found in the browser re-check, 2026-11-09:
 * the sign-in rows read "Sign_in" because the stored name was only capitalised).
 */
import { describe, expect, it } from 'vitest'
import { formatAction } from '@/features/audit-logs/components/audit-log-detail-sheet'

describe('formatAction', () => {
  it('writes the underscore of a stored action name as a space', () => {
    expect(formatAction('sign_in')).toBe('sign in')
    expect(formatAction('password_changed')).toBe('password changed')
    expect(formatAction('signed_out_other_devices')).toBe('signed out other devices')
    expect(formatAction('staff_offboarded')).toBe('staff offboarded')
  })

  it('leaves a one-word action alone', () => {
    expect(formatAction('update')).toBe('update')
    expect(formatAction('create')).toBe('create')
  })
})

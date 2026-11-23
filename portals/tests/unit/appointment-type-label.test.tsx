/**
 * `useAppointmentTypeLabel` (Task 8.8, P2-07): a visit's type as the clinic wrote it.
 *
 * `appointments.type` holds the type's NAME, its lowercase slug (`check_up`). The day's lists, the details
 * dialog and the alert toast printed it as it was ("Check_up"). The hook turns it into the lookup's display
 * name ("Check-up"), or the name made readable ("Check up") when the clinic has no display name or no row,
 * by the same rule the server's texts use. The Appointment Types lookup is the one every picker shares.
 */
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const lookup = vi.hoisted(() => ({
  rows: [] as Array<{ name: string; displayName: string | null }>,
  calls: [] as Array<{ type: string; options: unknown }>,
}))
vi.mock('@/shared/hooks/use-lookup', () => ({
  useLookup: (type: string, options?: unknown) => {
    lookup.calls.push({ type, options })
    return { rows: lookup.rows, isLoading: false, error: null }
  },
}))

import { useAppointmentTypeLabel } from '@/shared/utils/appointment-type-label'

afterEach(() => {
  lookup.rows = []
  lookup.calls = []
})

describe('useAppointmentTypeLabel', () => {
  it('is the display name the clinic set up', () => {
    lookup.rows = [{ name: 'check_up', displayName: 'Check-up' }]
    const { result } = renderHook(() => useAppointmentTypeLabel())

    expect(result.current('check_up')).toBe('Check-up')
  })

  it('matches the stored name whatever its capitals', () => {
    lookup.rows = [{ name: 'Check_Up', displayName: 'Check-up' }]
    const { result } = renderHook(() => useAppointmentTypeLabel())

    expect(result.current('check_up')).toBe('Check-up')
    expect(result.current('CHECK_UP')).toBe('Check-up')
  })

  it('a type with no display name, or no row, is its name made readable, never the stored name', () => {
    lookup.rows = [{ name: 'scaling', displayName: null }]
    const { result } = renderHook(() => useAppointmentTypeLabel())

    expect(result.current('scaling')).toBe('Scaling')
    expect(result.current('teeth_whitening')).toBe('Teeth whitening')
    expect(result.current('root-canal')).toBe('Root canal')
  })

  it('no type at all is a consultation, as the server’s texts say', () => {
    const { result } = renderHook(() => useAppointmentTypeLabel())

    expect(result.current(null)).toBe('Consultation')
    expect(result.current(undefined)).toBe('Consultation')
    expect(result.current('')).toBe('Consultation')
  })

  it('reads the shared appointment-types lookup, and waits when it is told to', () => {
    renderHook(() => useAppointmentTypeLabel({ enabled: false }))
    renderHook(() => useAppointmentTypeLabel())

    expect(lookup.calls[0]).toEqual({ type: 'appointment-types', options: { enabled: false } })
    expect(lookup.calls[1].type).toBe('appointment-types')
  })

  it('gives the same function until the lookup changes (an effect may depend on it)', () => {
    lookup.rows = [{ name: 'check_up', displayName: 'Check-up' }]
    const { result, rerender } = renderHook(() => useAppointmentTypeLabel())
    const first = result.current

    rerender()
    expect(result.current).toBe(first)

    lookup.rows = [{ name: 'check_up', displayName: 'Check up (new)' }]
    rerender()
    expect(result.current).not.toBe(first)
    expect(result.current('check_up')).toBe('Check up (new)')
  })
})

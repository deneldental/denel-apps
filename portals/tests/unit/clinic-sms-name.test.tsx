/**
 * `useClinicSmsName()` — the clinic's name as every patient text says it (Fix batch F1, 3-9).
 *
 * The welcome, reminder, lab and plan texts say the Short name from Clinic Info ("Denel Dental"); a
 * recall, birthday or follow-up composed on a portal screen said the long name ("Denel Dental
 * Clinic"). The Short name is read in one place, so Bulk SMS, Holidays and the composers agree.
 */
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const branding = vi.hoisted(() => ({ current: {} as { name?: string; shortName?: string } }))
vi.mock('@/lib/branding-context', () => ({ useBranding: () => branding.current }))

import { clinicSmsName, useClinicSmsName } from '@/shared/hooks/use-clinic-sms-name'

describe('useClinicSmsName', () => {
  it('is the Short name', () => {
    branding.current = { name: 'Smile Dental Clinic', shortName: 'Smile Dental' }
    expect(renderHook(() => useClinicSmsName()).result.current).toBe('Smile Dental')
  })

  it('falls back to the full name when there is no Short name', () => {
    branding.current = { name: 'Smile Dental Clinic', shortName: '' }
    expect(renderHook(() => useClinicSmsName()).result.current).toBe('Smile Dental Clinic')
  })

  it('falls back to the built-in name when the branding holds neither', () => {
    branding.current = {}
    expect(renderHook(() => useClinicSmsName()).result.current).toBe('Denel Dental')
  })
})

describe('clinicSmsName', () => {
  it('is the same rule for code that has the branding in hand', () => {
    expect(clinicSmsName({ name: 'Long Name', shortName: 'Short' })).toBe('Short')
    expect(clinicSmsName({ name: 'Long Name', shortName: null })).toBe('Long Name')
    expect(clinicSmsName({ name: null, shortName: null })).toBe('Denel Dental')
  })
})

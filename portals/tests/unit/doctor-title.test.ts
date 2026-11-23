/**
 * Fix round 1 (review minor) — the portal has ONE rule for putting "Dr." in front of a doctor's name.
 *
 * The in-clinic bell cut a leading "Dr" off with a pattern, which turned a doctor named "Drew Mensah" into
 * "Dr. ew Mensah"; the Overview card had a copy of the server's word-aware rule of its own.
 * `withDoctorTitle` is that rule, the same as `backend/src/lib/doctor-name.ts`: a name that already starts
 * with the WORD "Dr" or "Dr." keeps its title as written, anything else gets "Dr. " in front.
 */
import { describe, expect, it } from 'vitest'
import { withDoctorTitle } from '@/shared/utils/doctor-title'

describe('withDoctorTitle', () => {
  it('a bare name gets the title', () => {
    expect(withDoctorTitle('Kofi Boateng')).toBe('Dr. Kofi Boateng')
    expect(withDoctorTitle('Mensah')).toBe('Dr. Mensah')
  })

  it('"Drew Mensah" is a name, not a title: it gets one', () => {
    expect(withDoctorTitle('Drew Mensah')).toBe('Dr. Drew Mensah')
    expect(withDoctorTitle('Dre')).toBe('Dr. Dre')
    expect(withDoctorTitle('Drake Owusu')).toBe('Dr. Drake Owusu')
  })

  it('a name that already carries the title as a word keeps it, as it was written', () => {
    expect(withDoctorTitle('Dr. Efua Mensah')).toBe('Dr. Efua Mensah')
    expect(withDoctorTitle('Dr Kojo Aidoo')).toBe('Dr Kojo Aidoo')
    expect(withDoctorTitle('DR. kofi')).toBe('DR. kofi')
    expect(withDoctorTitle('dr ama')).toBe('dr ama')
  })

  it('the title on its own is already a title', () => {
    expect(withDoctorTitle('dr')).toBe('dr')
    expect(withDoctorTitle('Dr.')).toBe('Dr.')
  })

  it('spaces round the name neither hide a title nor come along with it', () => {
    expect(withDoctorTitle('  Kofi  ')).toBe('Dr. Kofi')
    expect(withDoctorTitle('  Dr. Kofi ')).toBe('  Dr. Kofi ')
  })

  it('a blank name has nobody to title', () => {
    expect(withDoctorTitle('')).toBe('')
    expect(withDoctorTitle('   ')).toBe('   ')
  })
})

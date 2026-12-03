/**
 * The portal's `withDoctorTitle` IS the shared rule (Task 8.22-F fix round 1, I-2).
 *
 * The portal had ONE rule for putting "Dr." in front of a doctor's name since fix round 1 of the first walk (the
 * in-clinic bell cut a leading "Dr" off with a pattern, which turned "Drew Mensah" into "Dr. ew Mensah"); the
 * server had a word-for-word copy, each pinned by a list of names of its own. The rule now lives once, in
 * `@denel/utils` (`packages/utils/src/doctor-title.ts`; its test, `doctor-title.test.ts` beside it, holds the table
 * of names: "Mr Dan" and "Prof. Ama" keep their titles, "Drew" and "Mister" are names, a blank name is returned as
 * typed). `@/shared/utils/doctor-title` only re-exports it. This file proves the wiring: if the portal grows a
 * rule of its own again, the first test fails.
 */
import { withDoctorTitle as sharedRule } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { withDoctorTitle } from '@/shared/utils/doctor-title'

describe('the portal’s withDoctorTitle', () => {
  it('is the shared rule itself, not a copy of it', () => {
    expect(sharedRule).toBeTypeOf('function')
    expect(withDoctorTitle).toBe(sharedRule)
  })

  it('answers as the shared rule does: a plain name is titled, a titled one is left as it was typed', () => {
    expect(withDoctorTitle('Kofi Boateng')).toBe('Dr. Kofi Boateng')
    expect(withDoctorTitle('Mr Dan')).toBe('Mr Dan')
  })
})

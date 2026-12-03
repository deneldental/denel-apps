/**
 * The name a patient text or page gives a doctor (Task 8.9: P2-06).
 *
 * A doctor made by "Add specialist" is a `doctors` row with a `specialistId` and NO `userId`
 * (routes/doctors.ts), so a sender that read only `doctor.user.name` said "with your doctor" while the
 * appointment list, which normalises the two sources, named him. `doctorDisplayName` is the one rule.
 */
import { withDoctorTitle as sharedRule } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { doctorDisplayName, withDoctorTitle } from '../../src/lib/doctor-name'

describe('doctorDisplayName', () => {
  it('a doctor with a login is the login’s name, with Dr. in front', () => {
    expect(doctorDisplayName({ user: { name: 'Kofi Asante' }, specialist: null })).toBe(
      'Dr. Kofi Asante'
    )
  })

  it('a doctor made by Add specialist (a specialist and no user) is the specialist’s name', () => {
    expect(
      doctorDisplayName({ user: null, specialist: { name: 'Mathias Elorm', user: null } })
    ).toBe('Dr. Mathias Elorm')
    // The same when the relation is not loaded at all.
    expect(doctorDisplayName({ specialist: { name: 'Mathias Elorm' } })).toBe('Dr. Mathias Elorm')
  })

  it('a specialist with a login is named by the login, which is the name the account carries', () => {
    expect(
      doctorDisplayName({
        user: null,
        specialist: { name: 'M. Elorm', user: { name: 'Mathias Elorm' } },
      })
    ).toBe('Dr. Mathias Elorm')
  })

  it('the order is the user, then the specialist’s login, then the specialist', () => {
    expect(
      doctorDisplayName({
        user: { name: 'First' },
        specialist: { name: 'Third', user: { name: 'Second' } },
      })
    ).toBe('Dr. First')
    expect(
      doctorDisplayName({ user: null, specialist: { name: 'Third', user: { name: 'Second' } } })
    ).toBe('Dr. Second')
  })

  it('a blank name is skipped, not used', () => {
    expect(
      doctorDisplayName({
        user: { name: '  ' },
        specialist: { name: 'Mathias Elorm', user: { name: '' } },
      })
    ).toBe('Dr. Mathias Elorm')
    expect(
      doctorDisplayName({ user: { name: null }, specialist: { name: null, user: null } })
    ).toBeNull()
  })

  it('does not put a second Dr. on a name that has one', () => {
    for (const name of ['Dr. Kofi Asante', 'Dr Kofi Asante', 'DR. kofi asante', 'dr kofi']) {
      expect(doctorDisplayName({ user: { name } }), name).toBe(name)
    }
    expect(doctorDisplayName({ user: { name: ' Dr. Kofi Asante ' } })).toBe('Dr. Kofi Asante')
  })

  it('a name that merely begins with those letters is a name (Drew, Draper)', () => {
    expect(doctorDisplayName({ user: { name: 'Drew Mensah' } })).toBe('Dr. Drew Mensah')
    expect(doctorDisplayName({ user: { name: 'Draper' } })).toBe('Dr. Draper')
  })

  it('no doctor, or no name at all: null (the sender says "your doctor")', () => {
    expect(doctorDisplayName(null)).toBeNull()
    expect(doctorDisplayName(undefined)).toBeNull()
    expect(doctorDisplayName({})).toBeNull()
    expect(doctorDisplayName({ user: null, specialist: null })).toBeNull()
  })
})

// Fix round 1 of Task 8.22-F (I-2): the rule itself (which names already carry a title, what "Drew" is, spaces, a
// blank name) lives once, in `@denel/utils` (`packages/utils/src/doctor-title.test.ts` holds the table of names).
// `withDoctorTitle` here is that function, re-exported under the name the server's files have always imported it
// by; these tests prove the wiring and that `doctorDisplayName` uses it.
describe('withDoctorTitle', () => {
  it('is the shared rule itself, not a copy of it', () => {
    expect(sharedRule).toBeTypeOf('function')
    expect(withDoctorTitle).toBe(sharedRule)
  })

  it('answers as the shared rule does: a plain name is titled, a titled one is left as it was typed', () => {
    expect(withDoctorTitle('Kofi Asante')).toBe('Dr. Kofi Asante')
    expect(withDoctorTitle('Mr Dan')).toBe('Mr Dan')
  })

  it('is the rule doctorDisplayName uses: the same answer for the same name', () => {
    for (const name of [
      'Kofi Asante',
      'Dr. Kofi Asante',
      'DR. kofi',
      'Drew Mensah',
      'dr kofi',
      'Mr Dan',
      'Prof. Kofi',
    ]) {
      expect(withDoctorTitle(name), name).toBe(doctorDisplayName({ user: { name } }))
    }
  })
})

// Task 8.22-F (P2-235): "Mr Dan" was listed, printed and texted as "Dr. Mr Dan": the rule knew only the title
// "Dr". A name that already starts with an honorific keeps it as it was typed, and is not titled again.
describe('doctorDisplayName and the other honorifics', () => {
  it('keeps the honorific of a login, a specialist’s login and a specialist', () => {
    expect(doctorDisplayName({ user: { name: 'Mr Dan' } })).toBe('Mr Dan')
    expect(doctorDisplayName({ user: null, specialist: { name: 'Mrs Ama', user: null } })).toBe(
      'Mrs Ama'
    )
    expect(
      doctorDisplayName({ user: null, specialist: { name: 'M.', user: { name: ' Prof. Kofi ' } } })
    ).toBe('Prof. Kofi')
    // A plain name is still titled, so the rule did not stop doing its job.
    expect(doctorDisplayName({ user: { name: 'Dan' } })).toBe('Dr. Dan')
  })
})

/**
 * The name a patient text or page gives a doctor (Task 8.9: P2-06).
 *
 * A doctor made by "Add specialist" is a `doctors` row with a `specialistId` and NO `userId`
 * (routes/doctors.ts), so a sender that read only `doctor.user.name` said "with your doctor" while the
 * appointment list, which normalises the two sources, named him. `doctorDisplayName` is the one rule.
 */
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

// Task 8.9, fix round 1 (review Minor 4): three routes wrote their own "Dr." step with a case-sensitive
// `startsWith('Dr. ') || startsWith('Dr ')`, so a login named "DR. kofi" was "Dr. DR. kofi" in the lists
// and "DR. kofi" in the text and on the page. `withDoctorTitle` is the one rule, and `doctorDisplayName`
// uses it.
describe('withDoctorTitle', () => {
  it('a bare name gets "Dr. " in front', () => {
    expect(withDoctorTitle('Kofi Asante')).toBe('Dr. Kofi Asante')
    expect(withDoctorTitle('Unknown')).toBe('Dr. Unknown')
  })

  it('a name that already carries the title is returned as it is, whatever the dot or the capitals', () => {
    for (const name of [
      'Dr. Kofi Asante',
      'Dr Kofi Asante',
      'DR. kofi asante',
      'dr kofi',
      'DR kofi',
    ]) {
      expect(withDoctorTitle(name), name).toBe(name)
    }
    // The title on its own is the title, not a name to be titled again.
    expect(withDoctorTitle('Dr')).toBe('Dr')
    expect(withDoctorTitle('Dr.')).toBe('Dr.')
  })

  it('a name that merely begins with those letters is a name (Drew, Draper, Drake)', () => {
    expect(withDoctorTitle('Drew Mensah')).toBe('Dr. Drew Mensah')
    expect(withDoctorTitle('Draper')).toBe('Dr. Draper')
    expect(withDoctorTitle('drake owusu')).toBe('Dr. drake owusu')
  })

  it('an empty or blank name stays as it is: there is nobody to title', () => {
    expect(withDoctorTitle('')).toBe('')
    expect(withDoctorTitle('   ')).toBe('   ')
  })

  it('spaces round the name neither hide a title nor come along with the name', () => {
    expect(withDoctorTitle(' Dr. Kofi Asante ')).toBe(' Dr. Kofi Asante ')
    expect(withDoctorTitle('  Kofi Asante ')).toBe('Dr. Kofi Asante')
  })

  it('is the rule doctorDisplayName uses: the same answer for the same name', () => {
    for (const name of ['Kofi Asante', 'Dr. Kofi Asante', 'DR. kofi', 'Drew Mensah', 'dr kofi']) {
      expect(withDoctorTitle(name), name).toBe(doctorDisplayName({ user: { name } }))
    }
  })
})

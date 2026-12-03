/**
 * Task 8.22-F fix round 1 (I-2) — ONE rule for "Dr." in front of a doctor's name.
 *
 * The rule used to exist twice, word for word: the server's (`backend/src/lib/doctor-name.ts`) and the portal's
 * (`portals/src/shared/utils/doctor-title.ts`), each pinned by a list of names of its own, so a title added to one
 * (say "Rev") would have shown "Dr. Rev Kofi" on one screen and "Rev Kofi" on another with nothing failing: the
 * same drift that left `GET /api/doctors/me`, reception's row and the Google calendar's name with copies of their
 * own. It lives here now. Both files re-export it and keep only a test that proves they ARE this function, so this
 * is the one place the table of names is kept.
 *
 * (`first-name.ts` has its own, longer list of titles: that one skips a title to find a first name to greet, a
 * different job, and it stays as it is.)
 */
import { describe, expect, it } from 'vitest'
import { withDoctorTitle } from './doctor-title'

describe('withDoctorTitle', () => {
  it.each([
    ['Kofi Boateng', 'Dr. Kofi Boateng'],
    ['Mensah', 'Dr. Mensah'],
    ['Kofi', 'Dr. Kofi'],
    ['Dan', 'Dr. Dan'],
    ['Unknown', 'Dr. Unknown'],
  ])('a plain name gets the title: %s', (name, titled) => {
    expect(withDoctorTitle(name)).toBe(titled)
  })

  it.each([
    'Dr Kojo Aidoo',
    'Dr. Efua Mensah',
    'DR. kofi',
    'DR kofi',
    'dr ama',
    'dr. kofi',
    'DR. kofi asante',
    'Dr.Kofi',
    'Doctor Mensah',
    'Prof Kofi',
    'Prof. Kofi',
    'PROF. kofi',
    'Professor Mensah',
    'Mr Dan',
    'Mr. Dan',
    'MR DAN',
    'mr dan',
    'Mrs Ama',
    'Mrs. Ama Quaye',
    'Ms Efua',
    'Ms. Efua',
    'Miss Yaa',
    'Sir Isaac',
  ])('a name that already starts with a title, as a word, is returned as it was typed: %s', (name) => {
    expect(withDoctorTitle(name)).toBe(name)
  })

  it.each([
    'dr',
    'Dr',
    'Dr.',
    'DR.',
    'Doctor',
    'Prof',
    'Professor',
    'Mr',
    'Mr.',
    'Mrs',
    'Mrs.',
    'Ms',
    'Miss',
    'Sir',
  ])('a title on its own is already a title, and is not titled again: %s', (name) => {
    expect(withDoctorTitle(name)).toBe(name)
  })

  it.each([
    ['Drew Mensah', 'Dr. Drew Mensah'],
    ['Dre', 'Dr. Dre'],
    ['Drake Owusu', 'Dr. Drake Owusu'],
    ['drake owusu', 'Dr. drake owusu'],
    ['Draper', 'Dr. Draper'],
    ['Mister Jones', 'Dr. Mister Jones'],
    ['Missy Elliot', 'Dr. Missy Elliot'],
    ['Sirius', 'Dr. Sirius'],
    ['Siri Owusu', 'Dr. Siri Owusu'],
    ['Profit Mensah', 'Dr. Profit Mensah'],
    ['Doctorate Lab', 'Dr. Doctorate Lab'],
    ['Doctorow', 'Dr. Doctorow'],
    ['Msgr Kofi', 'Dr. Msgr Kofi'],
    ['Mrsomething', 'Dr. Mrsomething'],
  ])('a name that merely begins with the letters of a title is a name: %s', (name, titled) => {
    expect(withDoctorTitle(name)).toBe(titled)
  })

  it('only the START of the name is read: a title later in it is part of a name', () => {
    expect(withDoctorTitle('Kwame Dr Mensah')).toBe('Dr. Kwame Dr Mensah')
    expect(withDoctorTitle('Kofi Mr')).toBe('Dr. Kofi Mr')
  })

  it('spaces round the name neither hide a title nor come along with the name', () => {
    expect(withDoctorTitle('  Kofi  ')).toBe('Dr. Kofi')
    expect(withDoctorTitle('  Dan  ')).toBe('Dr. Dan')
    // A titled name is handed back untouched, spaces and all: it is what was typed.
    expect(withDoctorTitle('  Dr. Kofi ')).toBe('  Dr. Kofi ')
    expect(withDoctorTitle(' Dr. Kofi Asante ')).toBe(' Dr. Kofi Asante ')
    expect(withDoctorTitle('  Mr Dan ')).toBe('  Mr Dan ')
  })

  it('a blank name has nobody to title and is returned as it was typed', () => {
    expect(withDoctorTitle('')).toBe('')
    expect(withDoctorTitle('   ')).toBe('   ')
  })
})

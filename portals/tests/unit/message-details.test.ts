/**
 * The details the Birthday and Follow-up SMS tabs can fill (Fix batch F1, UX-31).
 *
 * Bulk SMS said which details it fills and refused a message with any other; Birthday used
 * `{{name}}` and `{{age}}`, Follow-up `{{name}}`, `{{type}}` and `{{date}}`, with no check — so a
 * `{{date}}` typed into a birthday text, or a `{{firstName}}` where no first name was sent, reached
 * the patient as typed. Each tab fills its own details itself and leaves the clinic's name and the
 * patient's names to the server (the same three Bulk fills, written `{x}` or `{{x}}`).
 */
import { describe, expect, it } from 'vitest'
import {
  BIRTHDAY_DETAILS,
  FOLLOWUP_DETAILS,
  fillTabDetails,
  unfillableForTab,
} from '@/features/messaging/lib/message-details'

const tokens = (details: ReadonlyArray<{ token: string }>) => details.map((d) => d.token)

describe('the details each tab can fill', () => {
  it('Birthday: its own name and age, and the three the server fills', () => {
    expect(tokens(BIRTHDAY_DETAILS)).toEqual([
      'name',
      'age',
      'firstName',
      'patientName',
      'clinicName',
    ])
  })

  it('Follow-up: its own name, appointment type and date, and the three the server fills', () => {
    expect(tokens(FOLLOWUP_DETAILS)).toEqual([
      'name',
      'type',
      'date',
      'firstName',
      'patientName',
      'clinicName',
    ])
  })

  it('every detail says what it is', () => {
    for (const detail of [...BIRTHDAY_DETAILS, ...FOLLOWUP_DETAILS])
      expect(detail.label.length, detail.token).toBeGreaterThan(8)
  })
})

describe('unfillableForTab', () => {
  it('a text that uses only what the tab fills has nothing left over', () => {
    expect(
      unfillableForTab(
        'Happy Birthday {{name}}, {{age}} today! From {{clinicName}}',
        BIRTHDAY_DETAILS
      )
    ).toEqual([])
    expect(unfillableForTab('No details at all', BIRTHDAY_DETAILS)).toEqual([])
  })

  it('names what the tab cannot fill, as typed, once each, in order', () => {
    expect(
      unfillableForTab('Hi {{name}}, see you {{date}} at {{time}}, {date}', BIRTHDAY_DETAILS)
    ).toEqual(['date', 'time'])
    // A Follow-up detail is not a Birthday detail, and the other way round.
    expect(unfillableForTab('You are {{age}}', FOLLOWUP_DETAILS)).toEqual(['age'])
    expect(unfillableForTab('Your {{type}} visit', BIRTHDAY_DETAILS)).toEqual(['type'])
  })

  it('reads either spelling and any capitals, as the server does', () => {
    expect(
      unfillableForTab('{firstName} {FIRSTNAME} {{PatientName}} {{Name}}', BIRTHDAY_DETAILS)
    ).toEqual([])
  })

  it('a brace group that is not a plain name is not a detail the tab fills', () => {
    expect(unfillableForTab('Hi {first name}', BIRTHDAY_DETAILS)).toEqual(['first name'])
  })
})

describe('fillTabDetails', () => {
  it('fills the tab’s own details in either spelling and any capitals, in one pass', () => {
    expect(
      fillTabDetails('Hi {{name}} / {name} / {NAME}, {{age}}', { name: 'Ama Mensah', age: '34' })
    ).toBe('Hi Ama Mensah / Ama Mensah / Ama Mensah, 34')
  })

  it('leaves everything else for the server to fill', () => {
    expect(fillTabDetails('Hi {{firstName}} from {{clinicName}}, {{date}}', { name: 'Ama' })).toBe(
      'Hi {{firstName}} from {{clinicName}}, {{date}}'
    )
  })

  it('a value that looks like a detail is not filled again, and "$" in a value is literal', () => {
    expect(fillTabDetails('{{name}} is {{age}}', { name: '{{age}}', age: '34' })).toBe(
      '{{age}} is 34'
    )
    expect(fillTabDetails('Hi {{name}}', { name: 'Ama $& $1' })).toBe('Hi Ama $& $1')
  })
})

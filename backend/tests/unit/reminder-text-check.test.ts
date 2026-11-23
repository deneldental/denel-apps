/**
 * What a recare plan or a scheduled reminder may say (batch B2, 3-8).
 *
 * A recare message and a scheduled reminder are stored as text and sent later by the scheduler,
 * which fills only the free-form set (first name, full name, clinic name, date, time). They were
 * stored as sent: `Hi {name}, it is time for your check-up at {clinicName}` reached the patient
 * with `{name}` in it, and a copy is text, not a reference, so fixing a template later did not fix
 * the copies already queued. This is the write-time check both routes now share; it uses the same
 * reader as the templates screen (`unsupportedPlaceholders`).
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_REMINDER_TEXT_LENGTH,
  reminderTemplateRefusal,
  reminderTextRefusal,
} from '../../src/lib/reminder-text-check'

const TOO_LONG = 'The message is too long: at most 1000 characters.'
const CAN_USE =
  'The details it can use are {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}.'

describe('reminderTextRefusal', () => {
  it('lets a clean text through, in any of the spellings the scheduler fills', () => {
    expect(
      reminderTextRefusal('Hi {firstName}, see you at {clinicName} on {date} at {time}.')
    ).toBeNull()
    expect(
      reminderTextRefusal('Dear {Patientname}, {appointmentDate} {appointmentTime}')
    ).toBeNull()
    expect(reminderTextRefusal('No details at all')).toBeNull()
    expect(reminderTextRefusal('')).toBeNull()
  })

  it('names a detail it cannot fill, and says what it can', () => {
    expect(reminderTextRefusal('Hi {name}, it is time for your check-up')).toBe(
      `{name} is not a detail this text can use. ${CAN_USE}`
    )
  })

  it('names several, once each, in the order they appear', () => {
    expect(reminderTextRefusal('{doctor} will call about {url}; again {doctor}')).toBe(
      `{doctor} and {url} are not details this text can use. ${CAN_USE}`
    )
  })

  it('a double-brace detail is refused as typed (the scheduler would send {Ama})', () => {
    expect(reminderTextRefusal('Hi {{firstName}}')).toBe(
      `{{firstName}} is not a detail this text can use. ${CAN_USE}`
    )
  })

  it('does not use the words "braces", "placeholders" or "tags"', () => {
    const sentence = reminderTextRefusal('Hi {name} {{x}}') ?? ''
    expect(sentence).not.toMatch(/brace|placeholder|tag/i)
  })

  it('refuses more than 1000 characters, before it reads them', () => {
    expect(reminderTextRefusal('a'.repeat(1001))).toBe(TOO_LONG)
    expect(MAX_REMINDER_TEXT_LENGTH).toBe(1000)
    // The cap comes first: a text this long full of unknown details is "too long", not a list of
    // two hundred thousand names, and costs no more to refuse than a plain one.
    const hostile = Array.from({ length: 200_000 }, (_, i) => `{a${i}}`).join('')
    const started = Date.now()
    expect(reminderTextRefusal(hostile)).toBe(TOO_LONG)
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('counts the text without the spaces around it, like the templates screen', () => {
    expect(reminderTextRefusal(`  ${'a'.repeat(1000)}  `)).toBeNull()
    expect(reminderTextRefusal('a'.repeat(1000))).toBeNull()
  })
})

describe('reminderTemplateRefusal', () => {
  it('lets a template the scheduler can fill through', () => {
    expect(
      reminderTemplateRefusal({
        name: 'Appointment — Reminder',
        messageTemplate: 'Hello {patientName}, {date} at {time}.',
      })
    ).toBeNull()
  })

  it('refuses one that needs details a reminder cannot fill, naming it and them', () => {
    expect(
      reminderTemplateRefusal({
        name: 'Appointment — Confirmation link',
        messageTemplate: 'Hi {patientName}, with {doctor}. Confirm or cancel: {url}',
      })
    ).toBe(
      'The template "Appointment — Confirmation link" needs {doctor} and {url}, which a reminder cannot fill. Choose another template.'
    )
  })

  it('a template with a double-brace detail is refused too', () => {
    expect(
      reminderTemplateRefusal({ name: 'Bulk style', messageTemplate: 'Hi {{firstName}}' })
    ).toMatch(/needs \{\{firstName\}\}/)
  })
})

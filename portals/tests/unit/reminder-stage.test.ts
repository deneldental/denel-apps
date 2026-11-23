/**
 * Settings → Scheduling → Reminders: what a stage's hours may be, and how a stage is spoken of
 * (Fix batch F1, UX-1 and UX-3).
 *
 * A "Before Appointment" stage with no, zero or negative hours was saved ("Reminders updated
 * successfully"), printed as "null hours before" and then never sent: the scheduler skips it. The
 * dialog now accepts only a whole number of 1 or more, and (batch B2, phase 2) no more than the 720
 * hours (30 days) the server accepts.
 */
import { describe, expect, it } from 'vitest'
import {
  deleteQuestion,
  MAX_STAGE_HOURS,
  parseStageHours,
  STAGE_HOURS_MESSAGE,
  stageTiming,
} from '@/features/settings/lib/reminder-stage'

describe('parseStageHours', () => {
  it('accepts a whole number from 1 to 720, with or without spaces around it', () => {
    expect(parseStageHours('24')).toBe(24)
    expect(parseStageHours('1')).toBe(1)
    expect(parseStageHours(' 3 ')).toBe(3)
    expect(parseStageHours('048')).toBe(48)
  })

  it('accepts the most the server accepts, 720 hours (30 days), and refuses one more', () => {
    expect(MAX_STAGE_HOURS).toBe(720)
    expect(parseStageHours('720')).toBe(720)
    expect(parseStageHours('721')).toBeNull()
  })

  it('refuses a box left empty, zero, a negative number, a fraction and anything that is not a number', () => {
    for (const bad of ['', '  ', '0', '00', '-5', '1.5', '0.5', 'abc', '1e3', '2h', '١٢']) {
      expect(parseStageHours(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it('refuses more than the server accepts, however many digits', () => {
    for (const bad of ['721', '1000', '8760', '100000', '0721']) {
      expect(parseStageHours(bad), bad).toBeNull()
    }
  })

  it('refuses a number too large to be exact', () => {
    expect(parseStageHours('99999999999999999999')).toBeNull()
  })

  it('has one sentence for the refusal, and it says the most', () => {
    expect(STAGE_HOURS_MESSAGE).toBe(
      'Enter how many hours before the appointment to send it (1 to 720).'
    )
  })
})

describe('stageTiming', () => {
  it('says "1 hour before" and "n hours before", never "null hours before"', () => {
    expect(stageTiming({ triggerType: 'before_appointment', offsetHours: 1 })).toEqual({
      text: '1 hour before',
      neverSent: false,
    })
    expect(stageTiming({ triggerType: 'before_appointment', offsetHours: 24 })).toEqual({
      text: '24 hours before',
      neverSent: false,
    })
  })

  it('an on-booking stage goes straight away', () => {
    expect(stageTiming({ triggerType: 'on_booking', offsetHours: null })).toEqual({
      text: 'Immediate',
      neverSent: false,
    })
  })

  it('a before-appointment stage with no usable hours says it is never sent', () => {
    for (const offsetHours of [null, 0, -3, 1.5]) {
      const timing = stageTiming({ triggerType: 'before_appointment', offsetHours })
      expect(timing, String(offsetHours)).toEqual({
        text: 'Time not set - never sent',
        neverSent: true,
      })
    }
  })
})

describe('deleteQuestion', () => {
  it('names the stage and says what deleting it does', () => {
    expect(deleteQuestion({ triggerType: 'before_appointment', offsetHours: 24 })).toEqual({
      title: 'Delete the 24-hours-before reminder?',
      description: 'Patients will stop getting it. You can add it again with Add Stage.',
    })
    expect(deleteQuestion({ triggerType: 'before_appointment', offsetHours: 1 }).title).toBe(
      'Delete the 1-hour-before reminder?'
    )
    expect(deleteQuestion({ triggerType: 'on_booking', offsetHours: null }).title).toBe(
      'Delete the on-booking reminder?'
    )
  })

  it('does not claim patients get a stage that is never sent', () => {
    const question = deleteQuestion({ triggerType: 'before_appointment', offsetHours: null })
    expect(question.title).toBe('Delete the reminder that has no time set?')
    expect(question.description).toBe(
      'It is never sent, because no time is set. You can add a new one with Add Stage.'
    )
  })
})

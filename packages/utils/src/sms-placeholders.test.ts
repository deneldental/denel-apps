import { describe, expect, it } from 'vitest'
import { formatAmount, parseCurrency } from './currency'
import { clinicDayAndTime } from './date'
import {
  BULK_SMS_PLACEHOLDERS,
  bracedList,
  FREE_FORM_PLACEHOLDERS,
  fillBulkSms,
  isReminderStageSafe,
  placeholdersFor,
  placeholdersIn,
  previewSms,
  SMS_TEMPLATE_REGISTRY,
  type SmsTemplateKey,
  textUsesAppointment,
  unfilledPlaceholders,
  unsupportedForBulk,
  unsupportedPlaceholders,
} from './sms-placeholders'
import { textAudience } from './text-audience'

/**
 * Walk problems P1-12 / P1-13: every text is a template with `{placeholder}`s, and each sender
 * fills a fixed set of them. The registry says which, for every template, in one place.
 */
const KEYS = Object.keys(SMS_TEMPLATE_REGISTRY) as SmsTemplateKey[]

/** Every name a template's sender fills: the tokens and their aliases. */
function namesOf(key: string | null): string[] {
  return placeholdersFor(key).flatMap((p) => [p.token, ...(p.aliases ?? [])])
}

describe('the registry', () => {
  it('every registry default uses only its own placeholders', () => {
    for (const key of KEYS) {
      const { defaultText } = SMS_TEMPLATE_REGISTRY[key]
      expect(placeholdersIn(defaultText).length, key).toBeGreaterThan(0)
      expect(unsupportedPlaceholders(key, defaultText), key).toEqual([])
    }
  })

  it('every default fills completely in its own preview', () => {
    for (const key of KEYS) {
      expect(previewSms(key, SMS_TEMPLATE_REGISTRY[key].defaultText), key).not.toMatch(/[{}]/)
    }
  })

  it('no two placeholders of one template differ only by capitals', () => {
    // Matching ignores capitals, so two such names would fill each other's value.
    for (const key of [...KEYS, null]) {
      const names = namesOf(key).map((n) => n.toLowerCase())
      expect(new Set(names).size, String(key)).toBe(names.length)
    }
  })

  // 3-23: money in a patient text is written with formatAmount (the thousands separator), so the
  // CRM preview shows what is sent — "GHS 1,200.00", not "GHS 1200.00".
  it('the money samples are written the way the senders write money', () => {
    const money: Array<[string, string]> = [
      ['payment:confirmation', 'amount'],
      ['payment:with_balance', 'amount'],
      ['payment:with_balance', 'balance'],
      ['payment_plan:created', 'total'],
      ['payment_plan:created', 'perInstallment'],
      ['payment:plan_flexible', 'total'],
    ]
    for (const [key, token] of money) {
      const example = placeholdersFor(key).find((p) => p.token === token)?.example ?? ''
      expect(example, `${key} ${token}`).not.toBe('')
      expect(example, `${key} ${token}`).toBe(formatAmount(parseCurrency(example)))
    }
  })

  it('every placeholder says what it is and has a sample value', () => {
    // A detail that is empty for an adult has an empty sample: the preview shows an adult's text.
    const emptyForTheSamplePatient = new Set(['forPatient'])
    for (const key of [...KEYS, null]) {
      for (const p of placeholdersFor(key)) {
        expect(p.token, String(key)).toMatch(/^\w+$/)
        expect(p.label.trim(), `${key} ${p.token}`).not.toBe('')
        if (!emptyForTheSamplePatient.has(p.token))
          expect(p.example.trim(), `${key} ${p.token}`).not.toBe('')
        expect(p.example, `${key} ${p.token}`).not.toMatch(/[{}]/)
      }
      if (key) expect(SMS_TEMPLATE_REGISTRY[key].label.trim(), key).not.toBe('')
    }
  })

  // Batch B2, 3-11: a flexible plan has no instalment, so its text makes no promise of one.
  it('a flexible payment plan has a text of its own, which says nothing of instalments', () => {
    const flexible = SMS_TEMPLATE_REGISTRY['payment:plan_flexible']

    expect(flexible.label).toBe('Payment Plan — Created (flexible)')
    expect(flexible.defaultText).toBe(
      'Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.'
    )
    expect(flexible.defaultText).not.toMatch(/instal/i)
    // Its sender fills the plan's name-and-total details and the clinic's name — not the fixed
    // plan's instalment count and amount, so a flexible text edited in CRM cannot ask for them.
    // (Task 8.9: and who the text is addressed to and, for a child, whom it is about.)
    expect(flexible.placeholders.map((p) => p.token)).toEqual([
      'patientName',
      'clinicName',
      'total',
      'treatmentTypes',
      'recipientName',
      'recipientFirstName',
      'forPatient',
    ])
    expect(
      unsupportedPlaceholders('payment:plan_flexible', 'Pay {installments} of {perInstallment}')
    ).toEqual(['installments', 'perInstallment'])
  })

  it('the fixed plan text keeps its instalment details, and says the same as before', () => {
    expect(SMS_TEMPLATE_REGISTRY['payment_plan:created'].defaultText).toBe(
      'Dear {recipientName}, a payment plan of GHS {total} has been set up for your treatment{forPatient} ({treatmentTypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {clinicName}.'
    )
    expect(placeholdersFor('payment_plan:created').map((p) => p.token)).toEqual([
      'patientName',
      'clinicName',
      'total',
      'installments',
      'perInstallment',
      'treatmentTypes',
      'recipientName',
      'recipientFirstName',
      'forPatient',
    ])
  })

  it('both plan texts show the plan total the same way', () => {
    const total = (key: 'payment_plan:created' | 'payment:plan_flexible') =>
      placeholdersFor(key).find((p) => p.token === 'total')
    expect(total('payment:plan_flexible')).toEqual(total('payment_plan:created'))
  })

  it('the six lab texts end with the clinic name', () => {
    const lab = KEYS.filter((k) => k.startsWith('lab_status:'))
    expect(lab.sort()).toEqual(
      [
        'lab_status:cancelled',
        'lab_status:delayed',
        'lab_status:in_progress',
        'lab_status:ready_for_insertion',
        'lab_status:received',
        'lab_status:sent',
      ].sort()
    )
    for (const key of lab)
      expect(SMS_TEMPLATE_REGISTRY[key].defaultText, key).toMatch(/ - \{clinicName\}$/)
  })

  it('the free-form set is firstName, patientName, clinicName, date, time and who the text is for', () => {
    expect(FREE_FORM_PLACEHOLDERS.map((p) => p.token)).toEqual([
      'firstName',
      'patientName',
      'clinicName',
      'date',
      'time',
      'recipientName',
      'recipientFirstName',
      'forPatient',
    ])
    expect(namesOf(null)).toEqual(expect.arrayContaining(['appointmentDate', 'appointmentTime']))
    expect(placeholdersFor('appointment:reminder')).toBe(FREE_FORM_PLACEHOLDERS)
    expect(placeholdersFor('crm:appointment_reminder')).toBe(FREE_FORM_PLACEHOLDERS)
  })

  it('an unknown or missing key means the free-form set', () => {
    expect(placeholdersFor(null)).toBe(FREE_FORM_PLACEHOLDERS)
    expect(placeholdersFor(undefined)).toBe(FREE_FORM_PLACEHOLDERS)
    expect(placeholdersFor('my:own_template')).toBe(FREE_FORM_PLACEHOLDERS)
    expect(placeholdersFor('constructor')).toBe(FREE_FORM_PLACEHOLDERS)
  })
})

describe('reading a text', () => {
  it('placeholdersIn lists each placeholder once, as typed', () => {
    expect(
      placeholdersIn('Hi {Patientname}, {date} at {time}. {date} again, {{firstName}}')
    ).toEqual(['Patientname', 'date', 'time', '{firstName}'])
    expect(placeholdersIn('No placeholders here { } {}')).toEqual([])
    // Nothing between the braces, or only spaces, is not a placeholder.
    expect(placeholdersIn('{{}} {{ }} {  }')).toEqual([])
  })

  // Batch B1, 3-2: a sender fills only `{word}`. `{{firstName}}` reached the patient as `{Ama}` and
  // passed every "can this be sent" check, because the reader looked at the inner pair only.
  describe('a double-brace or spaced placeholder is ONE unsupported group, as typed (3-2)', () => {
    it('{{firstName}} is reported as {{firstName}}, not as the supported firstName', () => {
      expect(placeholdersIn('Hi {{firstName}}, see you on {{date}}.')).toEqual([
        '{firstName}',
        '{date}',
      ])
      expect(unsupportedPlaceholders(null, 'Hi {{firstName}}, see you on {{date}}.')).toEqual([
        '{firstName}',
        '{date}',
      ])
      expect(bracedList(['{firstName}', '{date}'])).toBe('{{firstName}} and {{date}}')
    })

    it('{{{x}}} is one group, reported as typed', () => {
      expect(placeholdersIn('Hi {{{firstName}}}')).toEqual(['{{firstName}}'])
      expect(unsupportedPlaceholders(null, 'Hi {{{firstName}}}')).toEqual(['{{firstName}}'])
      expect(bracedList(['{{firstName}}'])).toBe('{{{firstName}}}')
    })

    it('{ firstName } stays unsupported, as typed', () => {
      expect(unsupportedPlaceholders(null, 'Hi { firstName }')).toEqual([' firstName '])
    })

    it('braces that do not pair up are one group too, as typed', () => {
      expect(unsupportedPlaceholders(null, 'Hi {{firstName}')).toEqual(['{firstName'])
      expect(unsupportedPlaceholders(null, 'Hi {firstName}}')).toEqual(['firstName}'])
    })

    it('a stage or a keyed template cannot be saved with one', () => {
      expect(isReminderStageSafe('Hi {{firstName}}, see you on {{date}}.')).toBe(false)
      expect(isReminderStageSafe('Hi {{{firstName}}}')).toBe(false)
      expect(isReminderStageSafe('Hi { firstName }')).toBe(false)
      expect(unsupportedPlaceholders('patient:welcome', 'Welcome {{patientName}}')).toEqual([
        '{patientName}',
      ])
    })

    it('single-brace placeholders next to each other are two groups', () => {
      expect(placeholdersIn('{firstName}{date}')).toEqual(['firstName', 'date'])
      expect(unsupportedPlaceholders(null, '{firstName}{date}{doctor}')).toEqual(['doctor'])
    })

    it('a brace group that holds another brace is read from the inside, as before', () => {
      expect(placeholdersIn('{a{b}')).toEqual(['b'])
    })

    it('the preview shows what is sent: the inner pair is filled, the outer braces stay', () => {
      expect(previewSms(null, 'Hi {{firstName}}')).toBe('Hi {Ama}')
    })
  })

  it('a brace group that is not a plain name is flagged too, as typed (fix round 2, M11)', () => {
    // Senders fill only {word}; these reach the patient as typed, so a screen must say so.
    const text = 'Hi {first name}, {patient-name} and { firstName } — {firstName}'
    expect(placeholdersIn(text)).toEqual(['first name', 'patient-name', ' firstName ', 'firstName'])
    expect(unsupportedPlaceholders(null, text)).toEqual([
      'first name',
      'patient-name',
      ' firstName ',
    ])
    expect(isReminderStageSafe('See you { date }')).toBe(false)
    // …while the preview, like the senders, fills only the plain names.
    expect(previewSms(null, text)).toBe('Hi {first name}, {patient-name} and { firstName } — Ama')
    expect(bracedList(['first name'])).toBe('{first name}')
  })

  it('reads a long text in linear time, in order (fix round 2, I1)', () => {
    const tokens = Array.from({ length: 50_000 }, (_, i) => `a${i}`)
    const text = tokens.map((t) => `{${t}}`).join(' ')
    const started = performance.now()
    const found = placeholdersIn(text)
    const unsupported = unsupportedPlaceholders(null, text)
    const elapsed = performance.now() - started
    expect(found).toEqual(tokens)
    expect(unsupported).toEqual(tokens)
    expect(elapsed).toBeLessThan(1000)
  })

  it('reads double-brace groups and runs of braces in linear time too (3-2)', () => {
    const doubled = Array.from({ length: 50_000 }, (_, i) => `{{a${i}}}`).join(' ')
    const started = performance.now()
    const found = placeholdersIn(doubled)
    const unsupported = unsupportedPlaceholders(null, doubled)
    const bulk = unsupportedForBulk(doubled)
    // Shapes that make a backtracking pattern quadratic: a long run of braces with nothing in
    // it, a long run followed by a word, many unclosed groups, and a long unclosed word.
    const hostile = [
      '{'.repeat(50_000),
      `${'{'.repeat(50_000)}x`,
      '{a'.repeat(50_000),
      '{ '.repeat(50_000),
      `{${'a'.repeat(200_000)}`,
      `${'}'.repeat(50_000)}`,
      `${'{x}'.repeat(30_000)}${'}'.repeat(30_000)}`,
    ]
    for (const text of hostile) {
      placeholdersIn(text)
      unsupportedPlaceholders(null, text)
      unsupportedForBulk(text)
      unfilledPlaceholders(text)
    }
    const elapsed = performance.now() - started
    expect(found).toHaveLength(50_000)
    expect(found[0]).toBe('{a0}')
    expect(unsupported).toEqual(found)
    expect(bulk).toHaveLength(50_000)
    expect(elapsed).toBeLessThan(2000)
  })

  it('matching ignores capitals', () => {
    expect(
      unsupportedPlaceholders(
        'patient:welcome',
        'Welcome to {ClinicName}, {Patientname}! ID {PatientID}'
      )
    ).toEqual([])
    expect(
      unsupportedPlaceholders(
        'payment:confirmation',
        'Dear {PATIENTNAME}, GHS {Amount} for {treatmenttypes}'
      )
    ).toEqual([])
    expect(previewSms('patient:welcome', '{Patientname} / {CLINICNAME}')).toBe(
      'Ama Mensah / Denel Dental'
    )
  })

  it('an alias counts as its placeholder', () => {
    expect(unsupportedPlaceholders('appointment:confirm_link', 'Hi {name} and {Name}')).toEqual([])
    expect(previewSms('appointment:confirm_link', 'Hi {name}')).toBe('Hi Ama Mensah')
    expect(unsupportedPlaceholders(null, '{appointmentDate} at {AppointmentTime}')).toEqual([])
    // `name` is an alias in the confirmation-link text only.
    expect(unsupportedPlaceholders('appointment:scheduled', 'Hi {name}')).toEqual(['name'])
  })

  it('{doctor} is unsupported in a free-form template', () => {
    expect(unsupportedPlaceholders(null, 'Hi {firstName}, see {doctor} on {date}')).toEqual([
      'doctor',
    ])
    expect(unsupportedPlaceholders('appointment:reminder', 'With {Doctor}')).toEqual(['Doctor'])
    // ...while the confirmation-link text fills it.
    expect(unsupportedPlaceholders('appointment:confirm_link', 'With {doctor}')).toEqual([])
  })

  it('reports each unsupported placeholder as typed', () => {
    expect(
      unsupportedPlaceholders('appointment:scheduled', 'Dear {patientName}, {Balance} {url} {date}')
    ).toEqual(['Balance', 'url'])
  })
})

describe('a reminder stage', () => {
  it('a reminder stage accepts only the free-form set', () => {
    expect(
      isReminderStageSafe(
        'Hello {patientName} ({firstName}), {date} at {time}, {appointmentDate} {appointmentTime} - {clinicName}'
      )
    ).toBe(true)
    expect(isReminderStageSafe('Hello {Patientname}, see you {DATE}')).toBe(true)
    expect(isReminderStageSafe('No placeholders at all')).toBe(true)
    expect(isReminderStageSafe(SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText)).toBe(
      false
    )
    expect(isReminderStageSafe('Confirm here: {url}')).toBe(false)
    expect(isReminderStageSafe('Hi {name}')).toBe(false)
    expect(isReminderStageSafe('With {doctor}')).toBe(false)
  })

  it('the shipped reminder is stage-safe', () => {
    expect(isReminderStageSafe(SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText)).toBe(
      true
    )
  })
})

describe('previewSms', () => {
  it('previewSms leaves nothing in braces for a supported text', () => {
    expect(
      previewSms(
        null,
        'Hi {firstName} {patientName}, {date} {time} {appointmentDate} {appointmentTime} {clinicName}'
      )
    ).not.toMatch(/[{}]/)
    expect(
      previewSms('payment_plan:created', SMS_TEMPLATE_REGISTRY['payment_plan:created'].defaultText)
    ).toBe(
      'Dear Ama Mensah, a payment plan of GHS 2,000.00 has been set up for your treatment (Scaling and Polishing). Payable in 5 installments of GHS 400.00. Thank you for choosing Denel Dental.'
    )
  })

  it('leaves a placeholder the template cannot fill as typed', () => {
    expect(previewSms(null, 'Hi {firstName}, confirm: {url}')).toBe('Hi Ama, confirm: {url}')
  })
})

describe('bracedList', () => {
  it('names placeholders, as typed, for a sentence', () => {
    expect(bracedList([])).toBe('')
    expect(bracedList(['Doctor'])).toBe('{Doctor}')
    expect(bracedList(['doctor', 'url'])).toBe('{doctor} and {url}')
    expect(bracedList(FREE_FORM_PLACEHOLDERS.map((p) => p.token))).toBe(
      '{firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}'
    )
  })
})

describe('Bulk SMS (fix round 2, I5)', () => {
  it('fills only the first name, the patient name and the clinic name', () => {
    expect(BULK_SMS_PLACEHOLDERS.map((p) => p.token)).toEqual([
      'firstName',
      'patientName',
      'clinicName',
    ])
  })

  it('unsupportedForBulk accepts both {x} and {{x}} spellings of those, and reports the rest as typed', () => {
    expect(
      unsupportedForBulk(
        'Hi {{firstName}} {PatientName} from {{ClinicName}} on {date} at {{time}} {first name}'
      )
    ).toEqual(['date', 'time', 'first name'])
    expect(unsupportedForBulk('Hello {firstName}, from {clinicName}')).toEqual([])
    // The shipped 24-hour reminder is about an appointment ({date}, {time}) and says who it is for
    // ({recipientName}, {forPatient}): none of that is Bulk's, so it is not a Bulk text.
    expect(unsupportedForBulk(SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText)).toEqual([
      'recipientName',
      'forPatient',
      'date',
      'time',
    ])
  })

  // 3-2: only the stages and the keyed texts treat `{{x}}` as unfillable; Bulk fills it.
  it('Bulk still accepts {{x}} for its three, but not three braces, uneven braces or spaces', () => {
    expect(unsupportedForBulk('Hi {{firstName}}, {{PatientName}} from {{clinicName}}')).toEqual([])
    expect(unsupportedForBulk('Hi {{{firstName}}}')).toEqual(['{{firstName}}'])
    expect(unsupportedForBulk('Hi {{firstName}')).toEqual(['{firstName'])
    expect(unsupportedForBulk('Hi {{ firstName }}')).toEqual([' firstName '])
  })
})

// Batch B1, 3-1: the last line of defence. A finished text must hold no placeholder-shaped token.
describe('unfilledPlaceholders (3-1)', () => {
  it('lists what is still in braces after every fill, once each, as typed, in order', () => {
    expect(
      unfilledPlaceholders('Hi Ama, reminder with {doctor}. Confirm or cancel: {url} {doctor}')
    ).toEqual(['doctor', 'url'])
  })

  it('catches {x}, {{x}} and { x }', () => {
    expect(unfilledPlaceholders('a {x} b')).toEqual(['x'])
    expect(unfilledPlaceholders('a {{x}} b')).toEqual(['{x}'])
    expect(unfilledPlaceholders('a { x } b')).toEqual([' x '])
    expect(unfilledPlaceholders('a {{ x }} b')).toEqual(['{ x }'])
    expect(unfilledPlaceholders('a {x}} b {{y} c')).toEqual(['x}', '{y'])
  })

  it('a text with nothing in braces is clean', () => {
    expect(unfilledPlaceholders('Hello Ama, see you on Tue, 3 Nov at 10:30 am.')).toEqual([])
    expect(unfilledPlaceholders('')).toEqual([])
    expect(unfilledPlaceholders('a { } b {} c')).toEqual([])
  })

  it('reads them with the same words the screens use', () => {
    expect(bracedList(unfilledPlaceholders('{doctor} {url}'))).toBe('{doctor} and {url}')
  })
})

describe('the labels (fix round 2, M12; Task 8.9)', () => {
  // Task 8.9 (P2-37): a patient reminder's date and time are the patient's next appointment, looked
  // up when it is sent; only a birthday message (not tied to a visit) still says the day it is sent.
  it('{date} and {time} say what they are for a patient reminder and for a birthday message', () => {
    for (const [token, when] of [
      ['date', 'the day it is sent'],
      ['time', 'the time it is sent'],
    ]) {
      const label = FREE_FORM_PLACEHOLDERS.find((p) => p.token === token)?.label ?? ''
      expect(label, token).toMatch(/appointment/)
      expect(label, token).toContain("patient reminder: the patient's next appointment")
      expect(label, token).toContain(`birthday message: ${when}`)
      expect(label, token).not.toMatch(/birthday or patient reminder/)
    }
  })

  it('the three audience details say who the text is for', () => {
    const label = (token: string) =>
      FREE_FORM_PLACEHOLDERS.find((p) => p.token === token)?.label ?? ''
    expect(label('recipientName')).toBe(
      "Who the text is addressed to: the patient, or a child's guardian"
    )
    expect(label('recipientFirstName')).toBe('The first name of whoever the text is addressed to')
    expect(label('forPatient')).toBe(
      "Whom the text is about, when it is sent to a child's guardian (empty for an adult)"
    )
    // The samples are the sample patient's, an adult: a preview reads word for word as it did.
    const example = (token: string) =>
      FREE_FORM_PLACEHOLDERS.find((p) => p.token === token)?.example
    expect(example('recipientName')).toBe('Ama Mensah')
    expect(example('recipientFirstName')).toBe('Ama')
    expect(example('forPatient')).toBe('')
  })
})

describe('the registry keys (fix round 2, M7)', () => {
  it('a mistyped key does not compile', () => {
    // @ts-expect-error 'memo:nwe' is not a template key
    const missing = SMS_TEMPLATE_REGISTRY['memo:nwe']
    expect(missing).toBeUndefined()
  })
})

describe('previewSms with the real values (fix round 2, part B)', () => {
  it('shows a value the screen knows instead of the sample, and keeps the rest as samples', () => {
    expect(
      previewSms(null, 'Hi {Patientname} ({firstName}), {date} at {TIME} — {clinicName}', {
        patientName: 'Kofi Boateng',
        clinicName: 'Smile Dental',
      })
    ).toBe('Hi Kofi Boateng (Ama), Tue, 3 Nov at 10:30 am — Smile Dental')
  })

  // 3-4: what an admin previews must have the shape of what is sent (clinicDayAndTime, date.ts).
  it('the sample date and time have the shape the senders write', () => {
    const sample = clinicDayAndTime(new Date('2026-11-03T10:30:00Z'))
    expect(previewSms(null, '{date} / {time}')).toBe(`${sample.date} / ${sample.time}`)
    expect(previewSms(null, '{appointmentDate} / {appointmentTime}')).toBe(
      `${sample.date} / ${sample.time}`
    )
  })

  it('an alias takes the value of its placeholder; what the sender cannot fill stays as typed', () => {
    expect(
      previewSms('appointment:confirm_link', '{name} at {clinicName}: {url}', {
        patientName: 'Kofi',
        clinicName: 'Smile Dental',
      })
    ).toBe('Kofi at Smile Dental: https://portal.deneldental.com/c/3f2a9c')
    expect(previewSms(null, 'See {doctor} or {name}', { patientName: 'Kofi' })).toBe(
      'See {doctor} or {name}'
    )
  })
})

describe('fillBulkSms (fix round 2, part B)', () => {
  const VALUES = { firstName: 'Ama', patientName: 'Ama Mensah', clinicName: 'Smile Dental' }

  it('fills the three in either spelling, whatever their capitals, and leaves the rest as typed', () => {
    expect(
      fillBulkSms('Hi {firstName} ({{PatientName}}) from {CLINICNAME}; see you {date}', VALUES)
    ).toBe('Hi Ama (Ama Mensah) from Smile Dental; see you {date}')
  })

  it('fills in one pass, and a $ in a value is literal', () => {
    expect(
      fillBulkSms('Dear {patientName} of {clinicName}', {
        ...VALUES,
        patientName: '{clinicName} $& Co',
      })
    ).toBe('Dear {clinicName} $& Co of Smile Dental')
  })
})

// ── Task 8.9: who a patient text is for (P2-25, P2-37, P2-38) ────────────────────────────────────
//
// A child's text goes to the guardian's number and used to greet the child by name. The shipped texts
// now say `{recipientName}` (the patient, or a child's guardian) and, where the sentence is about the
// patient, `{forPatient}` (" for Kojo" for a child, nothing for an adult). The old tokens keep their
// meaning, so a text a clinic edited and stored earlier still fills.

/** The shipped defaults as they were BEFORE Task 8.9, pinned: an adult must read exactly these. */
const SHIPPED_BEFORE: Record<string, string> = {
  'appointment:confirm_link':
    'Hi {patientName}, reminder: appointment at {clinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}',
  'appointment:scheduled':
    'Dear {patientName}, your appointment has been scheduled for {date} at {time}. Please arrive 30 minutes before time',
  'appointment:reminder':
    'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.',
  'crm:appointment_reminder':
    'Hello {patientName}, this is a reminder of your dental appointment on {date} at {time}. Please call us if you need to reschedule.',
  'patient:welcome':
    'Welcome to {clinicName}, {patientName}! Your Patient ID is {patientId}. We look forward to providing you with excellent dental care. Thank you!',
  'payment:confirmation':
    'Dear {patientName}, thank you for your payment of GHS {amount} for {treatmentTypes}. Thank you!',
  'payment:with_balance':
    'Dear {patientName}, thank you for your payment of GHS {amount} for {treatmentTypes}. Your current balance is GHS {balance}. Thank you!',
  'payment_plan:created':
    'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). Payable in {installments} installments of GHS {perInstallment}. Thank you for choosing {clinicName}.',
  'payment:plan_flexible':
    'Dear {patientName}, a payment plan of GHS {total} has been set up for your treatment ({treatmentTypes}). You can pay in amounts that suit you until the full amount is cleared.',
  'lab_status:sent':
    'Hi {firstName}, your {service} has been sent to our dental lab. We will keep you updated as it progresses. - {clinicName}',
  'lab_status:in_progress':
    'Hi {firstName}, your {service} is now being made at the lab. - {clinicName}',
  'lab_status:received':
    'Hi {firstName}, your {service} is on its way back to the clinic. - {clinicName}',
  'lab_status:ready_for_insertion':
    'Hi {firstName}, your {service} is ready. Please contact us to book your fitting appointment. - {clinicName}',
  'lab_status:delayed':
    'Hi {firstName}, there is a short delay on your {service}. New expected date: {expectedDate}. Apologies for the inconvenience. - {clinicName}',
  'lab_status:cancelled':
    'Hi {firstName}, your {service} lab order has been cancelled. Please contact us if you have any questions. - {clinicName}',
}

/** Every detail any of those texts uses, filled. */
const DETAILS = {
  patientName: 'Ama Mensah',
  firstName: 'Ama',
  clinicName: 'Denel Dental',
  date: 'Tue, 3 Nov',
  time: '10:30 am',
  doctor: 'Dr Kofi Asante',
  url: 'https://portal.deneldental.com/c/3f2a9c',
  patientId: 'FD-2610-A7K3',
  amount: '450.00',
  treatmentTypes: 'Scaling and Polishing',
  balance: '1,200.00',
  total: '2,000.00',
  installments: '5',
  perInstallment: '400.00',
  service: 'zirconia crown',
  expectedDate: '12 Nov 2026',
}

const ADULT = { name: 'Ama Mensah', isChild: false, guardianPhone: null }
const CHILD = {
  name: 'Kojo Mensah',
  isChild: true,
  guardianName: 'Abena Mensimah',
  guardianPhone: '0200000002',
}

describe('the reworded texts (Task 8.9)', () => {
  it('each reworded text, rendered for an adult, equals the text shipped before', () => {
    expect(Object.keys(SHIPPED_BEFORE).sort()).toEqual(
      KEYS.filter((k) =>
        /^(appointment|crm|patient|payment|payment_plan|lab_status):/.test(k)
      ).sort()
    )
    for (const [key, before] of Object.entries(SHIPPED_BEFORE)) {
      const now = SMS_TEMPLATE_REGISTRY[key as SmsTemplateKey].defaultText
      expect(now, key).not.toBe(before)
      expect(previewSms(key, now, { ...DETAILS, ...textAudience(ADULT) }), key).toBe(
        previewSms(key, before, DETAILS)
      )
    }
  })

  it('a text stored with the old tokens still fills (an edited text is never rewritten)', () => {
    for (const [key, before] of Object.entries(SHIPPED_BEFORE)) {
      expect(unsupportedPlaceholders(key, before), key).toEqual([])
      expect(previewSms(key, before, DETAILS), key).not.toMatch(/[{}]/)
    }
  })

  it('each reworded text, rendered for a child, addresses the guardian and says whom it is about', () => {
    const child = { ...DETAILS, ...textAudience(CHILD) }
    const said = (key: SmsTemplateKey) =>
      previewSms(key, SMS_TEMPLATE_REGISTRY[key].defaultText, child)
    expect(said('appointment:scheduled')).toBe(
      'Dear Abena Mensimah, your appointment for Kojo has been scheduled for Tue, 3 Nov at 10:30 am. Please arrive 30 minutes before time'
    )
    expect(said('appointment:confirm_link')).toBe(
      'Hi Abena Mensimah, reminder: appointment for Kojo at Denel Dental on Tue, 3 Nov at 10:30 am with Dr Kofi Asante. Confirm or cancel: https://portal.deneldental.com/c/3f2a9c'
    )
    expect(said('appointment:reminder')).toBe(
      'Hello Abena Mensimah, this is a reminder of your dental appointment for Kojo on Tue, 3 Nov at 10:30 am. Please call us if you need to reschedule.'
    )
    expect(said('patient:welcome')).toBe(
      'Welcome to Denel Dental, Abena Mensimah! Your Patient ID for Kojo is FD-2610-A7K3. We look forward to providing you with excellent dental care. Thank you!'
    )
    expect(said('payment:confirmation')).toBe(
      'Dear Abena Mensimah, thank you for your payment of GHS 450.00 for Scaling and Polishing for Kojo. Thank you!'
    )
    expect(said('payment:with_balance')).toBe(
      'Dear Abena Mensimah, thank you for your payment of GHS 450.00 for Scaling and Polishing for Kojo. Your current balance is GHS 1,200.00. Thank you!'
    )
    expect(said('payment_plan:created')).toBe(
      'Dear Abena Mensimah, a payment plan of GHS 2,000.00 has been set up for your treatment for Kojo (Scaling and Polishing). Payable in 5 installments of GHS 400.00. Thank you for choosing Denel Dental.'
    )
    expect(said('payment:plan_flexible')).toBe(
      'Dear Abena Mensimah, a payment plan of GHS 2,000.00 has been set up for your treatment for Kojo (Scaling and Polishing). You can pay in amounts that suit you until the full amount is cleared.'
    )
    expect(said('lab_status:ready_for_insertion')).toBe(
      'Hi Abena, your zirconia crown for Kojo is ready. Please contact us to book your fitting appointment. - Denel Dental'
    )
    expect(said('lab_status:delayed')).toBe(
      'Hi Abena, there is a short delay on your zirconia crown for Kojo. New expected date: 12 Nov 2026. Apologies for the inconvenience. - Denel Dental'
    )
  })

  it('no brace survives in any shipped text, for an adult, a child or a child with no guardian name', () => {
    const readers = [
      ADULT,
      CHILD,
      { ...CHILD, guardianName: null },
      { ...CHILD, guardianPhone: null },
      {},
    ]
    for (const reader of readers) {
      for (const key of Object.keys(SHIPPED_BEFORE) as SmsTemplateKey[]) {
        const text = previewSms(key, SMS_TEMPLATE_REGISTRY[key].defaultText, {
          ...DETAILS,
          ...textAudience(reader),
        })
        expect(text, `${key} ${JSON.stringify(reader)}`).not.toMatch(/[{}]/)
      }
    }
  })

  it('every reworded text can be filled by the sender of its own template', () => {
    for (const key of Object.keys(SHIPPED_BEFORE) as SmsTemplateKey[]) {
      expect(unsupportedPlaceholders(key, SMS_TEMPLATE_REGISTRY[key].defaultText), key).toEqual([])
    }
    // The two texts a reminder stage can be set to are inseparable from the free-form set: a stage
    // fills only that set, so the shipped reminder must be fillable from it alone.
    for (const key of ['appointment:reminder', 'crm:appointment_reminder'] as const) {
      expect(unsupportedPlaceholders(null, SMS_TEMPLATE_REGISTRY[key].defaultText), key).toEqual([])
      expect(isReminderStageSafe(SMS_TEMPLATE_REGISTRY[key].defaultText), key).toBe(true)
    }
  })

  it('the audience details are in the free-form set and in every patient-facing keyed template', () => {
    const audience = ['recipientName', 'recipientFirstName', 'forPatient']
    for (const key of Object.keys(SHIPPED_BEFORE)) {
      const tokens = placeholdersFor(key).map((p) => p.token)
      for (const token of audience) expect(tokens, `${key} ${token}`).toContain(token)
    }
    const free = FREE_FORM_PLACEHOLDERS.map((p) => p.token)
    for (const token of audience) expect(free, token).toContain(token)
  })
})

describe('textUsesAppointment (Task 8.9)', () => {
  it('textUsesAppointment finds date and time in any case', () => {
    for (const text of [
      'See you on {date}',
      'At {time}',
      'On {DATE} at {Time}',
      'Your visit: {appointmentDate}',
      'At {AppointmentTime}',
      'Hello {firstName}, {date}',
    ]) {
      expect(textUsesAppointment(text), text).toBe(true)
    }
  })

  it('is false for a text that names no appointment detail', () => {
    for (const text of [
      '',
      'Happy Birthday {firstName}! Warm wishes from {clinicName}.',
      'Hello {recipientName}{forPatient}',
      'The date is near',
      '{dateOfBirth} {times}',
    ]) {
      expect(textUsesAppointment(text), text).toBe(false)
    }
  })
})

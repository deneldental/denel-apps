/**
 * Every file that texts or e-mails people has been reviewed against the outreach rule (Task 8.12, fix
 * round 1b).
 *
 * The owner's rule: an archived patient, and one who asked not to be contacted, is left out of every
 * OUTREACH audience (a campaign, a list, a batch), while the texts and e-mails about one booked visit,
 * one payment, one lab case or one code are never filtered for either flag. The condition is one
 * function (`contactablePatientsWhere()` / `filterContactable`, `lib/comms-consent.ts`), but nothing
 * listed the DOORS that text or e-mail people, so two e-mail doors (`POST /api/email/send` and
 * `send-bulk`) went unchecked until a reviewer happened to read them. This test is that list.
 *
 * It reads the backend source (code, not comments) for every file that reaches the SMS gateway
 * (`sendSMS`) or an e-mail gateway (`sendEmail`) outside the files that define them: by a call, or by
 * the import that brings the sender in (which also finds one imported under another name, as
 * `routes/sms.ts` does with `sendSMS as sendSMSUtil`). Each file must be named in DOORS below with one
 * of four classes and a one-line reason:
 *
 *   outreach       texts or e-mails patients as a campaign, a list or an audience. Its own code must
 *                  ask the consent rule (a call of `filterContactable`, `contactablePatientsWhere` or
 *                  `getContactablePatientIds`).
 *   transactional  about ONE booked visit, payment, lab case, registration or code (booking,
 *                  confirmation, receipt, plan, lab notify, welcome, codes, the payment reminder):
 *                  never filtered, by the owner's rule.
 *   staff          texts or e-mails to staff (HR, tasks, memos, lateness, compliance, staff codes).
 *   system         anything else, with its reason.
 *
 * A file that mixes classes is classified by the strictest it contains (outreach before the others),
 * and its reason says so. The test fails when
 *   (a) a file reaches a gateway and is not listed: a new door, classify it against the outreach rule;
 *   (b) an outreach door asks no consent rule in its code;
 *   (c) a listed file no longer reaches a gateway: a stale entry;
 *   (d) a transactional, staff or system door asks the outreach condition (it is either outreach,
 *       or the never-filtered rule is being broken).
 */
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKEND_SRC, codeLines, sourceFiles, withoutComments } from './_source-scan'

type DoorClass = 'outreach' | 'transactional' | 'staff' | 'system'
interface Door {
  class: DoorClass
  /** One line: who is texted or e-mailed, and why that makes it this class. */
  why: string
}

/**
 * Every door, by path under `backend/src`, with its class and why (judged by reading each send site,
 * 2026-11-13). A new one is added here by whoever adds the door, after asking: is this a campaign, a
 * list or an audience of patients (outreach: it must filter), or about one visit, payment, lab case,
 * registration or code (transactional: never filtered), or to staff, or neither?
 */
const DOORS: Record<string, Door> = {
  // ── outreach: an audience of patients ────────────────────────────────────────
  'routes/sms.ts': {
    class: 'outreach',
    why: 'POST /api/sms/send (Bulk, birthday, follow-up, Holidays, the CRM composer) filters every batch with filterContactable; the retry of ONE stored message is a staff action, so the file is classed by its strictest door',
  },
  'routes/email.ts': {
    class: 'outreach',
    why: 'POST /api/email/send (the CRM e-mail composer) runs filterContactable on the listed recipients and /send-bulk asks contactablePatientsWhere of its audience query',
  },
  'lib/scheduler.ts': {
    class: 'outreach',
    why: "MIXED, so classed by the strictest: today's birthday text goes through filterContactable; a queued patient reminder is claimed, and a system-made row (the recare batch, the CRM auto-queue) for a patient archived or opted out since is closed unsent by handlePatientReminder at send time, a staff-made row being explicit; the booked-visit stage texts are transactional and never filtered",
  },

  // ── transactional: ONE booked visit, payment, lab case, registration or code ─
  'lib/appointment-reminders-service.ts': {
    class: 'transactional',
    why: 'the on-booking reminder stages of ONE booked visit',
  },
  'routes/appointments.ts': {
    class: 'transactional',
    why: 'the booking text of ONE appointment',
  },
  'routes/appointment-workflow.ts': {
    class: 'transactional',
    why: 'the confirmation-link text of ONE booked visit',
  },
  'routes/labs.ts': {
    class: 'transactional',
    why: 'the status text of ONE lab case that is ready (notify-patient)',
  },
  'routes/patients.ts': {
    class: 'transactional',
    why: 'the welcome text at registration and the patient-app invitation: ONE patient each',
  },
  'routes/payment-plans.ts': {
    class: 'transactional',
    why: "the text about ONE patient's payment plan",
  },
  'routes/reminders.ts': {
    class: 'transactional',
    why: 'the payment reminder for ONE patient a person chose (cool-down; the overdue amount is read on the server)',
  },
  'lib/payment-receipt-sms.ts': {
    class: 'transactional',
    why: 'the receipt text of ONE payment',
  },
  'lib/patient-otp.ts': {
    class: 'transactional',
    why: 'the sign-in and registration codes of the patient app: ONE code for ONE person',
  },

  // ── staff ────────────────────────────────────────────────────────────────────
  'lib/compliance-reminders.ts': {
    class: 'staff',
    why: 'renewal reminders of a compliance document, to the numbers set on the document (clinic staff)',
  },
  'lib/cron/jobs/lateness-policy.ts': {
    class: 'staff',
    why: 'attendance lateness texts to the staff concerned',
  },
  'lib/memo-notify.ts': {
    class: 'staff',
    why: 'important and critical memos texted to the staff they are for',
  },
  'lib/staff-otp.ts': {
    class: 'staff',
    why: 'the one-time codes texted to a staff member (new-device sign-in, password reset)',
  },
  'lib/task-notify.ts': {
    class: 'staff',
    why: 'new-task and task-reminder texts to the staff assigned',
  },
  'routes/staff-core.ts': {
    class: 'staff',
    why: "the decision on a staff member's request, texted to that staff member",
  },
  'routes/staff-registration.ts': {
    class: 'staff',
    why: 'the one-time code texted to a person registering as staff',
  },
  'lib/cron/jobs/aging-digest.ts': {
    class: 'staff',
    why: 'the receivables aging digest, e-mailed to the users who may read financial records',
  },
  'auth.ts': {
    class: 'staff',
    why: "the password-reset link e-mailed to the owner of ONE login (the apps' logins are staff)",
  },

  // ── system ───────────────────────────────────────────────────────────────────
  'routes/integrations.ts': {
    class: 'system',
    why: 'Integrations → Hubtel: one test text to a number the administrator types, to prove the keys work',
  },
}

/** The files that DEFINE the senders: everything else that reaches one of them is a door. */
const SENDER_FILES: Record<string, string> = {
  'lib/sms.ts': 'export async function sendSMS(',
  'lib/email.ts': 'export async function sendEmail(',
  'email.ts': 'export async function sendEmail(',
}

// ── The scan ──────────────────────────────────────────────────────────────────

type Gateway = 'SMS' | 'e-mail'
interface Reach {
  gateway: Gateway
  line: number
  how: string
}

const GATEWAYS: Gateway[] = ['SMS', 'e-mail']
const SENDER_NAME: Record<Gateway, string> = { SMS: 'sendSMS', 'e-mail': 'sendEmail' }
/** The sender modules, by the last segment of the path they are imported from. */
const SENDER_MODULE: Record<Gateway, string> = { SMS: 'sms', 'e-mail': 'email' }
const CALL: Record<Gateway, RegExp> = {
  SMS: /(?<![A-Za-z0-9_$])sendSMS\s*\(/,
  'e-mail': /(?<![A-Za-z0-9_$])sendEmail\s*\(/,
}
const NAME: Record<Gateway, RegExp> = {
  SMS: /(?<![A-Za-z0-9_$])sendSMS(?![A-Za-z0-9_$])/,
  'e-mail': /(?<![A-Za-z0-9_$])sendEmail(?![A-Za-z0-9_$])/,
}
const NAMED_IMPORT =
  /(?<![A-Za-z0-9_$])(?:import|export)\s*(?:type\s+)?\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2/g
const DYNAMIC_IMPORT = /(?<![A-Za-z0-9_$])import\s*\(\s*(['"])([^'"]+)\1\s*\)/g

const lastSegment = (path: string) => (path.split('/').pop() ?? '').replace(/\.(?:js|ts)$/, '')

/**
 * How a file reaches a gateway: it CALLS the sender, or it IMPORTS it (or loads its module at run
 * time). The import counts because an alias hides the call (`sendSMS as sendSMSUtil`).
 */
function gatewaysReached(text: string): Reach[] {
  const reaches: Reach[] = []
  for (const { line, text: code } of codeLines(text)) {
    for (const gateway of GATEWAYS)
      if (CALL[gateway].test(code))
        reaches.push({ gateway, line, how: `calls ${SENDER_NAME[gateway]}(` })
  }
  const code = withoutComments(text)
  const lineOf = (index: number) => code.slice(0, index).split('\n').length
  for (const m of code.matchAll(NAMED_IMPORT)) {
    for (const gateway of GATEWAYS)
      if (lastSegment(m[3]) === SENDER_MODULE[gateway] && NAME[gateway].test(m[1]))
        reaches.push({
          gateway,
          line: lineOf(m.index ?? 0),
          how: `imports ${SENDER_NAME[gateway]} from '${m[3]}'`,
        })
  }
  for (const m of code.matchAll(DYNAMIC_IMPORT)) {
    for (const gateway of GATEWAYS)
      if (lastSegment(m[2]) === SENDER_MODULE[gateway])
        reaches.push({
          gateway,
          line: lineOf(m.index ?? 0),
          how: `loads the ${gateway} sender '${m[2]}' at run time`,
        })
  }
  return reaches
}

/** A CALL of the consent rule, in code (a mention in a comment, or an import alone, is not one). */
const CONSENT_CALL =
  /(?<![A-Za-z0-9_$])(?:filterContactable|contactablePatientsWhere|getContactablePatientIds)\s*\(/
const asksConsentRule = (text: string) => codeLines(text).some((l) => CONSENT_CALL.test(l.text))

/** Why an outreach door does not filter, or null when its own code asks the consent rule. */
function outreachProblem(file: string, door: Door, codeOf: (file: string) => string) {
  if (door.class !== 'outreach' || asksConsentRule(codeOf(file))) return null
  return `${file} is an outreach door but asks no consent rule in its code (filterContactable, contactablePatientsWhere or getContactablePatientIds): it must filter`
}

/** Why a door that is NOT outreach asks the outreach condition, or null. */
function strayConsentProblem(file: string, door: Door, codeOf: (file: string) => string) {
  if (door.class === 'outreach' || !asksConsentRule(codeOf(file))) return null
  return `${file} is listed as ${door.class} but asks the outreach condition: it is either outreach (reclassify it) or the never-filtered rule for ${door.class} texts is being broken`
}

// ── What the scan finds in the real source ────────────────────────────────────

const relPath = (file: string) => relative(BACKEND_SRC, file).split(sep).join('/')
const textCache = new Map<string, string>()
/** A file's source; empty for a file that is gone, so a stale entry is reported by (c), not by a crash. */
const textOf = (rel: string) => {
  let text = textCache.get(rel)
  if (text === undefined) {
    try {
      text = readFileSync(join(BACKEND_SRC, rel), 'utf8')
    } catch {
      text = ''
    }
    textCache.set(rel, text)
  }
  return text
}

/** Every file under backend/src, other than the senders themselves, that reaches a gateway. */
function doorsFound(): Map<string, Reach[]> {
  const found = new Map<string, Reach[]>()
  for (const file of sourceFiles()) {
    const rel = relPath(file)
    if (rel in SENDER_FILES) continue
    const reaches = gatewaysReached(textOf(rel))
    if (reaches.length > 0) found.set(rel, reaches)
  }
  return found
}

describe('every door that texts or e-mails people has been reviewed against the outreach rule', () => {
  it('the scan can see each way a file reaches a gateway (so it cannot go blind)', () => {
    const reaching: Array<[string, Gateway]> = [
      ['await sendSMS([{ phone, message }])', 'SMS'],
      ['  const res = await sendSMS(recipients, undefined, "bulk")', 'SMS'],
      ['const r = await smsLib.sendSMS(chunk)', 'SMS'],
      ["import { sendSMS } from './sms'", 'SMS'],
      ["import { getHubtelCredentials, sendSMS as sendSMSUtil } from '../lib/sms'", 'SMS'],
      ["import {\n  getHubtelCredentials,\n  sendSMS as sendSMSUtil,\n} from '../lib/sms'", 'SMS'],
      ["export { sendSMS } from './sms'", 'SMS'],
      ["const { sendSMS: send } = await import('../lib/sms')", 'SMS'],
      ['await sendEmail(\n  { RESEND_API_KEY: key },\n  recipients\n)', 'e-mail'],
      ["import { sendEmail } from '../../email'", 'e-mail'],
      ["import { sendEmail as mail } from '../lib/email'", 'e-mail'],
    ]
    for (const [text, gateway] of reaching)
      expect(
        gatewaysReached(text).map((r) => r.gateway),
        text
      ).toContain(gateway)

    const harmless = [
      'sendSMS: z.boolean().optional(),',
      'const { data, sendSMS: shouldSendSMS } = parsed',
      '// await sendSMS(x)',
      '/* await sendEmail(x) */',
      "logError(err, { action: 'sendSMS' })",
      'let result: Awaited<ReturnType<typeof sendSMS>>',
      "import { getHubtelCredentials } from '../lib/sms'",
      "import { sendEmailSummary } from '../lib/email'",
      'const sendSMSUtil = 1',
    ]
    for (const text of harmless) expect(gatewaysReached(text), text).toHaveLength(0)
  })

  it('the scan can see a call of the consent rule, and not a mention of it', () => {
    for (const text of [
      'const ok = await filterContactable(db, rows)',
      '.where(and(listed, contactablePatientsWhere()))',
      'const ids = await getContactablePatientIds(db, patientIds)',
      'await filterContactable(\n  db,\n  rows\n)',
    ])
      expect(asksConsentRule(text), text).toBe(true)
    for (const text of [
      "import { filterContactable } from '../lib/comms-consent'",
      'import { contactablePatientsWhere, filterContactable } from "./comms-consent"',
      '// the send goes through filterContactable(db, rows)',
      '/* contactablePatientsWhere() */',
      "const note = 'filterContactable'",
      'type F = typeof filterContactable',
    ])
      expect(asksConsentRule(text), text).toBe(false)
  })

  it('the checks fail for the faults they exist for (a synthetic door each time)', () => {
    const code = (file: string) =>
      ({
        'routes/filters.ts': 'const rows = await filterContactable(db, all)',
        'routes/says-only.ts': '// filterContactable(db, all) would go here\nconst rows = all',
        'routes/imports-only.ts':
          "import { filterContactable } from '../lib/comms-consent'\nconst rows = all",
      })[file] ?? ''
    const outreach: Door = { class: 'outreach', why: 'a campaign to patients' }

    expect(outreachProblem('routes/filters.ts', outreach, code)).toBeNull()
    expect(outreachProblem('routes/says-only.ts', outreach, code)).toMatch(/asks no consent rule/)
    expect(outreachProblem('routes/imports-only.ts', outreach, code)).toMatch(
      /asks no consent rule/
    )
    // Only an outreach door is asked to filter; only a door that is not outreach may not.
    const transactional: Door = { class: 'transactional', why: 'one booked visit' }
    expect(outreachProblem('routes/says-only.ts', transactional, code)).toBeNull()
    expect(strayConsentProblem('routes/says-only.ts', transactional, code)).toBeNull()
    expect(strayConsentProblem('routes/filters.ts', transactional, code)).toMatch(
      /listed as transactional but asks the outreach condition/
    )
    expect(strayConsentProblem('routes/filters.ts', outreach, code)).toBeNull()
  })

  it('the senders are where the scan expects them (a rename would blind it)', () => {
    for (const [file, definition] of Object.entries(SENDER_FILES))
      expect(textOf(file), file).toContain(definition)
  })

  it('reads the whole backend source', () => {
    expect(sourceFiles().length).toBeGreaterThan(200)
  })

  it('names a class and a reason for every door', () => {
    const classes: DoorClass[] = ['outreach', 'transactional', 'staff', 'system']
    for (const [file, door] of Object.entries(DOORS)) {
      expect(classes, file).toContain(door.class)
      expect(door.why.length, `${file}: say who is texted or e-mailed, and why`).toBeGreaterThan(20)
    }
  })

  it('(a) every file that texts or e-mails people is listed, with a class', () => {
    const unlisted = [...doorsFound()]
      .filter(([file]) => !(file in DOORS))
      .map(
        ([file, reaches]) => `${file}:${reaches[0].line}  ${reaches[0].how} (${reaches[0].gateway})`
      )
    expect(
      unlisted,
      `a new door that texts or e-mails people: classify it against the outreach rule (outreach, transactional, staff or system) and add it to DOORS in this test:\n${unlisted.join('\n')}`
    ).toEqual([])
  })

  it('(b) every outreach door asks the consent rule in its code', () => {
    const problems = Object.entries(DOORS)
      .map(([file, door]) => outreachProblem(file, door, textOf))
      .filter((p): p is string => p !== null)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('(c) every listed file still texts or e-mails people', () => {
    const found = doorsFound()
    const stale = Object.keys(DOORS).filter((file) => !found.has(file))
    expect(
      stale,
      `listed, but no longer reaches the SMS or e-mail gateway (or gone): remove the entry:\n${stale.join('\n')}`
    ).toEqual([])
  })

  it('(d) no transactional, staff or system door asks the outreach condition', () => {
    const problems = Object.entries(DOORS)
      .map(([file, door]) => strayConsentProblem(file, door, textOf))
      .filter((p): p is string => p !== null)
    expect(problems, problems.join('\n')).toEqual([])
  })
})

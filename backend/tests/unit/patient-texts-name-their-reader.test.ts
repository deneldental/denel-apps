/**
 * Every text that names a patient says who it is addressed to (Task 8.9: P2-25).
 *
 * A child's text goes to the guardian's number. The shipped patient texts therefore say
 * `{recipientName}` / `{recipientFirstName}` / `{forPatient}`, and a sender fills them with
 * `...textAudience(patient)` (@denel/utils) — or with `freeFormSmsVars`, which does it for the
 * free-form texts. A sender that forgets leaves `{recipientName}` in the text, and `sendSMS` holds a
 * text with a detail left in it as a failed row: nothing reaches the patient, and nothing says why.
 * Each sender's own test uses a child so the omission shows there; this reads the source, so a NEW
 * sender of a patient text cannot be added without it either.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { describe, expect, it } from 'vitest'

const BACKEND = resolve(__dirname, '../..')
const SRC = join(BACKEND, 'src')

function sourceFiles(dir: string = SRC, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (name.endsWith('.ts')) out.push(full)
  }
  return out
}

const where = (file: string) => relative(BACKEND, file).split(sep).join('/')

/** The patient-facing keys: every shipped text whose default names `{recipientName}` or its first name. */
const PATIENT_KEYS = Object.entries(SMS_TEMPLATE_REGISTRY)
  .filter(([, t]) => /\{recipient(First)?Name\}/.test(t.defaultText))
  .map(([key]) => key)

/**
 * Files that name a patient-facing default and send nothing with it, and why. Anything else that does
 * must fill the reader's details.
 */
const NAMES_A_DEFAULT_WITHOUT_SENDING: Record<string, string> = {
  'src/lib/constants.ts':
    'DEFAULT_SMS_TEMPLATES only names the shipped texts for scripts/smoke-test-sms.ts, which fills them itself',
}

/** The arguments of the call whose `(` is at `open`, up to its matching `)`. */
function callText(code: string, open: number): string {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i++; i < code.length && code[i] !== ch; i++) if (code[i] === '\\') i++
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--
      if (depth === 0) return code.slice(open, i + 1)
    }
  }
  return code.slice(open)
}

describe('every sender of a patient text fills who it is for (Task 8.9)', () => {
  it('finds the patient-facing keys of the registry (the scan is not blind)', () => {
    expect(PATIENT_KEYS.sort()).toEqual(
      [
        'appointment:confirm_link',
        'appointment:reminder',
        'appointment:scheduled',
        'crm:appointment_reminder',
        'lab_status:cancelled',
        'lab_status:delayed',
        'lab_status:in_progress',
        'lab_status:ready_for_insertion',
        'lab_status:received',
        'lab_status:sent',
        'patient:welcome',
        'payment:confirmation',
        'payment:with_balance',
        'payment:plan_flexible',
        'payment_plan:created',
      ].sort()
    )
  })

  it('a file that sends a patient-facing default spreads textAudience, or uses freeFormSmsVars', () => {
    const named = new RegExp(
      `SMS_TEMPLATE_REGISTRY\\[\\s*'(${PATIENT_KEYS.map((k) => k.replace(/[:_]/g, (c) => `\\${c}`)).join('|')})'\\s*\\]`
    )
    const offenders: string[] = []
    let sending = 0
    for (const file of sourceFiles()) {
      const code = readFileSync(file, 'utf8')
      if (!named.test(code)) continue
      if (where(file) in NAMES_A_DEFAULT_WITHOUT_SENDING) continue
      sending++
      if (!/\btextAudience\(/.test(code) && !/\bfreeFormSmsVars\(/.test(code)) {
        offenders.push(where(file))
      }
    }
    // welcome, scheduled (the booking service), the confirmation link, the two payment texts, the plans.
    expect(sending).toBeGreaterThanOrEqual(5)
    expect(
      offenders,
      `these send a patient text without saying who it is for (textAudience):\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('a file that sends a lab text composes it with textAudience', () => {
    const code = readFileSync(join(SRC, 'lib', 'lab-sms.ts'), 'utf8')
    expect(code).toMatch(/\.\.\.textAudience\(/)
  })

  it('every freeFormSmsVars call names the child fields of the patient it texts', () => {
    const missing: string[] = []
    let calls = 0
    for (const file of sourceFiles()) {
      const code = readFileSync(file, 'utf8')
      if (where(file) === 'src/lib/sms-templates.ts') continue // the definition
      for (const match of code.matchAll(/\bfreeFormSmsVars\(/g)) {
        const at = match.index ?? 0
        const lineStart = code.lastIndexOf('\n', at) + 1
        if (/^\s*(\*|\/\/)/.test(code.slice(lineStart, at))) continue // a comment
        calls++
        const call = callText(code, at + 'freeFormSmsVars'.length)
        for (const field of ['isChild:', 'guardianName:', 'guardianPhone:']) {
          if (!call.includes(field)) {
            missing.push(`${where(file)}:${code.slice(0, at).split('\n').length} lacks ${field}`)
          }
        }
      }
    }
    // the booking stage, the 24-hour / 2-hour stage, the queued patient reminder, the birthday text.
    expect(calls).toBeGreaterThanOrEqual(4)
    expect(missing, missing.join('\n')).toEqual([])
  })
})

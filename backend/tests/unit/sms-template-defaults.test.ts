/**
 * One default per template (walk problems P1-12 / P1-13, Task 4.4).
 *
 * The same default text used to live in three places — the SQL seed, `lib/constants.ts` and an
 * inline fallback in each sender — and that duplication is how their placeholder spellings drifted
 * apart. Now `SMS_TEMPLATE_REGISTRY` (@denel/utils) holds it once. These tests read the migrations
 * that seed the keyed templates and the backend's own source:
 *   - the registry knows exactly the keyed templates a system can hold;
 *   - each default is the shipped text with only its placeholders re-spelled (and the lab texts
 *     signed with the clinic's name) — the wording a patient reads is unchanged;
 *   - no sender carries its own copy of a default.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import {
  isReminderStageSafe,
  placeholdersIn,
  SMS_TEMPLATE_REGISTRY,
  type SmsTemplateKey,
  unsupportedPlaceholders,
} from '@denel/utils'
import { describe, expect, it } from 'vitest'

const BACKEND = resolve(__dirname, '../..')
const MIGRATIONS = join(BACKEND, 'migrations')
const SRC = join(BACKEND, 'src')

const KEYS = Object.keys(SMS_TEMPLATE_REGISTRY) as SmsTemplateKey[]

// ── The migrations ──────────────────────────────────────────────────────────

const SQL_STRING = /'((?:[^']|'')*)'/g

function sqlStrings(text: string): string[] {
  return [...text.matchAll(SQL_STRING)].map((m) => m[1].replace(/''/g, "'"))
}

/** Every `INSERT INTO "reminder_templates" (…) SELECT …` of one migration, as column → value. */
function seededTemplates(file: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = []
  for (const statement of readFileSync(join(MIGRATIONS, file), 'utf8').split(
    '--> statement-breakpoint'
  )) {
    const insert = statement.match(
      /INSERT INTO "reminder_templates"\s*\(([^)]*)\)\s*(?:SELECT|VALUES\s*\()([\s\S]*?)(?:\bWHERE\b|\bON CONFLICT\b|;|$)/
    )
    if (!insert) continue
    const columns = insert[1].split(',').map((c) => c.trim().replace(/"/g, ''))
    const values = sqlStrings(insert[2])
    out.push(Object.fromEntries(columns.map((column, i) => [column, values[i]])))
  }
  return out
}

const migrationFiles = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort()

/** key → shipped text, from every migration that seeds a keyed template. */
const SEEDED = new Map<string, string>()
for (const file of migrationFiles) {
  for (const row of seededTemplates(file)) {
    if (row.key) SEEDED.set(row.key, row.messageTemplate)
  }
}

/** Keys in the registry that no migration seeds, and why. */
const NOT_SEEDED_BEFORE_4_4: Record<string, string> = {
  'crm:appointment_reminder':
    "written by the CRM automation's reminder sync, removed in Task 4.4; stores may hold it",
}

/** The first texts, as migrations 0169 and 0173 shipped them. */
function shippedText(file: string, key: string): string | undefined {
  return seededTemplates(file).find((row) => row.key === key)?.messageTemplate
}

/** One spelling for the shipped texts (migration 0236, sections 4 and 5). */
function respelled(text: string): string {
  return text
    .replace(/\{ClinicName\}/g, '{clinicName}')
    .replace(/\{Patientname\}/g, '{patientName}')
    .replace(/\{name\}/g, '{patientName}')
    .replace(/\{PatientID\}/g, '{patientId}')
    .replace(/\{treatmenttypes\}/g, '{treatmentTypes}')
    .replace(/ - Framada Dental$/, ' - {clinicName}')
}

/**
 * Task 8.9 (migration 0244): the patient-facing defaults say who they are addressed to — a child's text
 * goes to the guardian — so they name `{recipientName}` / `{recipientFirstName}` and, where the sentence
 * is about the patient, `{forPatient}`. For an adult the reader is the patient and `{forPatient}` is
 * empty, so a default read for an adult is the shipped text with its placeholders re-spelled: the
 * wording an adult reads is unchanged.
 */
function readForAnAdult(text: string): string {
  return text
    .replace(/\{recipientName\}/g, '{patientName}')
    .replace(/\{recipientFirstName\}/g, '{firstName}')
    .replace(/\{forPatient\}/g, '')
}

describe('the registry and the shipped templates', () => {
  it('reads the seeded templates out of the migrations (the scan is not blind)', () => {
    // 0169 seeds the six lab texts, 0173 the fourteen others, 0236 the 24-hour reminder.
    expect(SEEDED.size).toBeGreaterThanOrEqual(21)
    expect(SEEDED.get('patient:welcome')).toMatch(/^Welcome to /)
    expect(SEEDED.get('lab_status:delayed')).toMatch(/\{expectedDate\}/)
  })

  it("the keys of the shipped templates are exactly the registry's", () => {
    const shipped = new Set([...SEEDED.keys(), ...Object.keys(NOT_SEEDED_BEFORE_4_4)])
    expect([...KEYS].sort()).toEqual([...shipped].sort())
  })

  // Task 8.9: read for an adult, a default is still the shipped text with only its placeholders
  // re-spelled — the wording an adult reads has not changed. (The staff texts have no reader to name,
  // and are compared as they are.)
  it('each default is the shipped text with only its placeholders re-spelled', () => {
    for (const [file, prefix] of [
      ['0169_sms_template_keys.sql', 'lab_status:'],
      ['0173_sms_system_templates.sql', ''],
    ] as const) {
      const keys = seededTemplates(file)
        .map((row) => row.key)
        .filter((key) => key.startsWith(prefix))
      expect(keys.length, file).toBeGreaterThan(0)
      for (const key of keys) {
        const shipped = shippedText(file, key)
        expect(shipped, key).toBeDefined()
        expect(readForAnAdult(SMS_TEMPLATE_REGISTRY[key as SmsTemplateKey]?.defaultText), key).toBe(
          respelled(shipped as string)
        )
      }
    }
  })

  it('the patient-facing defaults name who they are addressed to; the staff texts are unchanged', () => {
    const patientFacing = KEYS.filter((key) =>
      /^(lab_status|appointment|crm|patient|payment|payment_plan):/.test(key)
    )
    expect(patientFacing).toHaveLength(15)
    for (const key of patientFacing) {
      const text = SMS_TEMPLATE_REGISTRY[key].defaultText
      expect(text, key).toMatch(/\{recipient(First)?Name\}/)
      expect(text, key).not.toMatch(/\{patientName\}|\{firstName\}/)
    }
    for (const key of KEYS.filter((k) => !patientFacing.includes(k))) {
      expect(SMS_TEMPLATE_REGISTRY[key].defaultText, key).not.toMatch(
        /\{(recipient(First)?Name|forPatient)\}/
      )
    }
  })

  it('every default uses only its own placeholders', () => {
    for (const key of KEYS) {
      const text = SMS_TEMPLATE_REGISTRY[key].defaultText
      expect(placeholdersIn(text).length, key).toBeGreaterThan(0)
      expect(unsupportedPlaceholders(key, text), key).toEqual([])
    }
  })

  it('no default says Framada', () => {
    for (const key of KEYS) {
      expect(SMS_TEMPLATE_REGISTRY[key].defaultText, key).not.toMatch(/framada/i)
      expect(SMS_TEMPLATE_REGISTRY[key].label, key).not.toMatch(/framada/i)
    }
  })

  it('the new default stage template is stage-safe', () => {
    const text = SMS_TEMPLATE_REGISTRY['appointment:reminder'].defaultText
    // Task 8.9: it greets the reader (a child's guardian) and says whom the visit is for; a stage
    // fills both from the free-form set, so it stays stage-safe.
    expect(text).toBe(
      'Hello {recipientName}, this is a reminder of your dental appointment{forPatient} on {date} at {time}. Please call us if you need to reschedule.'
    )
    expect(isReminderStageSafe(text)).toBe(true)
    // …and read for an adult it is the text 0236 seeded.
    expect(readForAnAdult(text)).toBe(SEEDED.get('appointment:reminder'))
  })
})

// ── The backend's own source ────────────────────────────────────────────────

function sourceFiles(dir: string = SRC, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (name.endsWith('.ts')) out.push(full)
  }
  return out
}

/**
 * The arguments of the call whose `(` is at `open`, split at the top-level commas. Strings,
 * template literals and nested brackets are skipped over, so a comma inside them does not split.
 */
function callArguments(code: string, open: number): string[] {
  const args: string[] = []
  let depth = 0
  let start = open + 1
  for (let i = open; i < code.length; i++) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i++; i < code.length && code[i] !== ch; i++) if (code[i] === '\\') i++
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth--
      if (depth === 0) {
        args.push(code.slice(start, i))
        break
      }
    } else if (ch === ',' && depth === 1) {
      args.push(code.slice(start, i))
      start = i + 1
    }
  }
  return args.map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

/** Every `resolveSmsTemplate(…)` call in `code` — not its declaration, not a comment. */
function resolveCalls(code: string): Array<{ line: number; fallback: string | undefined }> {
  const calls: Array<{ line: number; fallback: string | undefined }> = []
  for (const match of code.matchAll(/resolveSmsTemplate\(/g)) {
    const at = match.index ?? 0
    const lineStart = code.lastIndexOf('\n', at) + 1
    const lineText = code.slice(lineStart, code.indexOf('\n', at)).trim()
    if (/^(\*|\/\/|\/\*)/.test(lineText) || /function resolveSmsTemplate\(/.test(lineText)) continue
    calls.push({
      line: code.slice(0, at).split('\n').length,
      fallback: callArguments(code, at + 'resolveSmsTemplate'.length)[2],
    })
  }
  return calls
}

/** The registry's text, or an env override of it: `[process.env.X ||] SMS_TEMPLATE_REGISTRY[k].defaultText`. */
const NAMES_THE_REGISTRY =
  /^(process\.env\.[A-Z_]+ \|\| )?SMS_TEMPLATE_REGISTRY\[[^\]'"`]*('[^']*')?[^\]'"`]*\]\.defaultText$/

describe('no sender carries its own copy of a default', () => {
  it('the scan itself can tell a literal from the registry (so it cannot go blind)', () => {
    const fallbackOf = (code: string) => resolveCalls(code)[0]?.fallback ?? ''
    expect(
      NAMES_THE_REGISTRY.test(
        fallbackOf('await resolveSmsTemplate(db, key, SMS_TEMPLATE_REGISTRY[key].defaultText)')
      )
    ).toBe(true)
    expect(
      NAMES_THE_REGISTRY.test(
        fallbackOf(
          "resolveSmsTemplate(\n  db,\n  'patient:welcome',\n  process.env.WELCOME_SMS || SMS_TEMPLATE_REGISTRY['patient:welcome'].defaultText\n)"
        )
      )
    ).toBe(true)
    expect(
      NAMES_THE_REGISTRY.test(fallbackOf("resolveSmsTemplate(db, 'x', 'Hi {name}, (a, b)')"))
    ).toBe(false)
    expect(
      NAMES_THE_REGISTRY.test(
        fallbackOf("resolveSmsTemplate(db, 'x', process.env.X || 'Dear {Patientname}')")
      )
    ).toBe(false)
    expect(
      NAMES_THE_REGISTRY.test(fallbackOf(`resolveSmsTemplate(db, k, \`\${verb}: {title}.\`)`))
    ).toBe(false)
    expect(
      NAMES_THE_REGISTRY.test(
        fallbackOf("resolveSmsTemplate(db, k, SMS_TEMPLATE_REGISTRY[k].defaultText + ' extra')")
      )
    ).toBe(false)
    expect(resolveCalls(' * `resolveSmsTemplate(db, key, fallback)` reads…')).toEqual([])
  })

  it('no sender passes a literal text as its fallback', () => {
    const offenders: string[] = []
    let calls = 0
    for (const file of sourceFiles()) {
      const where = relative(BACKEND, file).split(sep).join('/')
      for (const call of resolveCalls(readFileSync(file, 'utf8'))) {
        calls++
        if (!NAMES_THE_REGISTRY.test(call.fallback ?? ''))
          offenders.push(`${where}:${call.line}  ${call.fallback}`)
      }
    }
    // welcome, scheduled, confirmation link, the two payment texts, payment plan, memo, task,
    // lateness, compliance.
    expect(calls).toBeGreaterThanOrEqual(10)
    expect(
      offenders,
      `these take their fallback from somewhere other than SMS_TEMPLATE_REGISTRY:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it("no shipped text is copied into the backend's code", () => {
    const texts = new Set([
      ...KEYS.map((key) => SMS_TEMPLATE_REGISTRY[key].defaultText),
      ...SEEDED.values(),
    ])
    const copies: string[] = []
    for (const file of sourceFiles()) {
      const code = readFileSync(file, 'utf8')
      for (const text of texts) {
        if (code.includes(text))
          copies.push(`${relative(BACKEND, file).split(sep).join('/')}: ${text.slice(0, 50)}…`)
      }
    }
    expect(copies, copies.join('\n')).toEqual([])
  })
})

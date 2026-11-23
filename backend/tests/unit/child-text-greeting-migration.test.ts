/**
 * Migration 0244 — a child's text greets the guardian (production walk, Task 8.9: P2-25, P2-38).
 * DB-free: these tests read the SQL, the older migrations, the journal and the registry. What the
 * migration DOES to a populated database (the exact old text becomes the new, an edited text is
 * untouched, a second run changes nothing) is tests/integration/new-system-defaults-migration.test.ts.
 *
 * A child's text goes to the guardian's number but greeted the child by name. The shipped texts now
 * say `{recipientName}` / `{recipientFirstName}` and, where the sentence is about the patient,
 * `{forPatient}` (SMS_TEMPLATE_REGISTRY, @denel/utils). A system that already holds the previous
 * default gets the new one, and ONLY then:
 *   - an UPDATE names the exact text the LAST migration that wrote its key left, so a text an
 *     administrator edited is never touched, a row that is missing matches nothing, and a second run
 *     changes nothing;
 *   - `crm:appointment_reminder` has no UPDATE: no migration ever wrote it, a store that holds it
 *     wrote it itself, and its new default comes from the registry.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SMS_TEMPLATE_REGISTRY, type SmsTemplateKey, unsupportedPlaceholders } from '@denel/utils'
import { describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const FILE = '0244_child_text_greeting.sql'

/** A quoted SQL literal, or a run of anything that is not one. */
const LITERAL_OR_SPACE = /'(?:[^']|'')*'|\s+/g
const LITERAL_OR_PAREN_SPACE = /'(?:[^']|'')*'|\( | \)/g

/**
 * A migration's statements, split where `migrate.mjs` splits them, without their comment lines and
 * with the spaces outside the quoted texts tidied (a text itself is kept byte for byte).
 */
function statements(file: string): string[] {
  return readFileSync(join(MIGRATIONS, file), 'utf8')
    .split('--> statement-breakpoint')
    .map((chunk) =>
      chunk
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .replace(LITERAL_OR_SPACE, (m) => (m.startsWith("'") ? m : ' '))
        .replace(LITERAL_OR_PAREN_SPACE, (m) => (m.startsWith("'") ? m : m.trim()))
        .trim()
    )
    .filter(Boolean)
}

const unquote = (literal: string) => literal.replace(/''/g, "'")
const literals = (sql: string) => [...sql.matchAll(/'((?:[^']|'')*)'/g)].map((m) => unquote(m[1]))

// ── The forms of a statement that writes a text ─────────────────────────────

/** 0236's and this migration's form: the new text, then the key and the EXACT old text it must hold. */
const TEMPLATE_REWRITE =
  /^UPDATE "reminder_templates" SET "messageTemplate" = '((?:[^']|'')*)', "updatedAt" = now\(\) WHERE "key" = '([\w:]+)' AND "messageTemplate" = '((?:[^']|'')*)';?$/
const STATUS_REWRITE =
  /^UPDATE "lab_case_statuses" SET "smsTemplate" = '((?:[^']|'')*)', "updatedAt" = now\(\) WHERE "name" = '(\w+)' AND "smsTemplate" = '((?:[^']|'')*)';?$/
/** 0169 / 0173 / 0236 / 0239: a seed, written only when no row of the key exists. */
const TEMPLATE_SEED =
  /^INSERT INTO "reminder_templates" \("name", "messageTemplate", "key"\) SELECT (.*?) WHERE /
/** 0165: the per-status text of a lab status, written without a guard (it ran on a fresh table). */
const STATUS_SEED =
  /^UPDATE "lab_case_statuses" SET "smsTemplate" = '((?:[^']|'')*)' WHERE "name" = '(\w+)';?$/

type Rewrite = { where: string; from: string; to: string }

function rewritesIn(sql: readonly string[], form: RegExp): Rewrite[] {
  return sql.flatMap((s) => {
    const m = s.match(form)
    return m ? [{ to: unquote(m[1]), where: m[2], from: unquote(m[3]) }] : []
  })
}

// ── What the older migrations left in the store ─────────────────────────────

/** Every migration before this one, in the order the runner applies them. */
const EARLIER = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql') && f < FILE)
  .sort()

/**
 * key → the text it holds after the LAST migration that wrote it, found by reading them all in order:
 * a seed (INSERT … SELECT) sets it, a rewrite (UPDATE … SET) replaces it. The tests below compare
 * 0244's "old text" to this, so a migration that is added later and rewrites a key again is noticed.
 */
function lastWrittenTemplates(): Map<string, { text: string; file: string }> {
  const held = new Map<string, { text: string; file: string }>()
  for (const file of EARLIER) {
    for (const s of statements(file)) {
      const seed = s.match(TEMPLATE_SEED)
      if (seed) {
        const [, text, key] = literals(seed[1])
        held.set(key, { text, file })
        continue
      }
      const rewrite = s.match(TEMPLATE_REWRITE)
      if (rewrite) held.set(rewrite[2], { text: unquote(rewrite[1]), file })
    }
  }
  return held
}

/** status → the text it holds after the last migration that wrote it (0165, then 0236). */
function lastWrittenStatusTexts(): Map<string, { text: string; file: string }> {
  const held = new Map<string, { text: string; file: string }>()
  for (const file of EARLIER) {
    for (const s of statements(file)) {
      const seed = s.match(STATUS_SEED)
      if (seed) {
        held.set(seed[2], { text: unquote(seed[1]), file })
        continue
      }
      const rewrite = s.match(STATUS_REWRITE)
      if (rewrite) held.set(rewrite[2], { text: unquote(rewrite[1]), file })
    }
  }
  return held
}

const SQL = statements(FILE)
const templateRewrites = rewritesIn(SQL, TEMPLATE_REWRITE)
const statusRewrites = rewritesIn(SQL, STATUS_REWRITE)

/** The keys a migration ever wrote that Task 8.9 rewords. */
const REWRITTEN_KEYS = [
  'patient:welcome',
  'appointment:scheduled',
  'appointment:confirm_link',
  'appointment:reminder',
  'payment:confirmation',
  'payment:with_balance',
  'payment_plan:created',
  'payment:plan_flexible',
  'lab_status:sent',
  'lab_status:in_progress',
  'lab_status:received',
  'lab_status:ready_for_insertion',
  'lab_status:delayed',
  'lab_status:cancelled',
]
const LAB_STATUSES = [
  'sent',
  'in_progress',
  'received',
  'ready_for_insertion',
  'delayed',
  'cancelled',
]

/** What an adult reads: the reader is the patient and `{forPatient}` is empty. */
function readForAnAdult(text: string): string {
  return text
    .replace(/\{recipientName\}/g, '{patientName}')
    .replace(/\{recipientFirstName\}/g, '{firstName}')
    .replace(/\{forPatient\}/g, '')
}

describe('migration 0244 — a child’s text greets the guardian', () => {
  it('every UPDATE names the exact text of the last migration that wrote its key; the new text equals the registry default; crm:appointment_reminder gets no UPDATE; the journal has the entry', () => {
    // Every statement is an UPDATE of the exact old text: nothing is matched by key alone.
    const updates = SQL.filter((s) => s.startsWith('UPDATE '))
    const loose = updates.filter((s) => !TEMPLATE_REWRITE.test(s) && !STATUS_REWRITE.test(s))
    expect(loose, `an UPDATE without the exact old text:\n${loose.join('\n')}`).toEqual([])
    expect(updates).toHaveLength(REWRITTEN_KEYS.length + LAB_STATUSES.length)

    // …whose old text is what the LAST migration that wrote the key left.
    const lastWritten = lastWrittenTemplates()
    for (const r of templateRewrites) {
      expect(lastWritten.has(r.where), `${r.where}: no migration wrote it`).toBe(true)
      expect(r.from, `${r.where} (last written by ${lastWritten.get(r.where)?.file})`).toBe(
        lastWritten.get(r.where)?.text
      )
      // …and whose new text is the registry's default.
      expect(r.to, r.where).toBe(SMS_TEMPLATE_REGISTRY[r.where as SmsTemplateKey].defaultText)
      expect(r.to, r.where).not.toBe(r.from)
    }
    const lastStatus = lastWrittenStatusTexts()
    for (const r of statusRewrites) {
      expect(r.from, `${r.where} (last written by ${lastStatus.get(r.where)?.file})`).toBe(
        lastStatus.get(r.where)?.text
      )
      expect(r.to, r.where).toBe(
        SMS_TEMPLATE_REGISTRY[`lab_status:${r.where}` as SmsTemplateKey].defaultText
      )
    }

    // crm:appointment_reminder: no migration ever wrote it, and this one does not either.
    expect(lastWritten.has('crm:appointment_reminder')).toBe(false)
    expect(SQL.join('\n')).not.toContain('crm:appointment_reminder')
    expect(templateRewrites.map((r) => r.where)).not.toContain('crm:appointment_reminder')

    // The journal has the entry, right after 0243 and later than it.
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{
        idx: number
        version: string
        when: number
        tag: string
        breakpoints: boolean
      }>
    }
    const at = journal.entries.findIndex((e) => e.tag === '0244_child_text_greeting')
    const previous = journal.entries.findIndex((e) => e.tag === '0243_lab_cost_accrual')
    expect(journal.entries[at]).toEqual({
      idx: 244,
      version: '7',
      when: 1791867600000,
      tag: '0244_child_text_greeting',
      breakpoints: true,
    })
    expect(at).toBe(previous + 1)
    expect(journal.entries[at].when).toBeGreaterThan(journal.entries[previous].when)
  })

  it('rewrites each patient text a migration ever wrote, once, and nothing else', () => {
    expect(templateRewrites.map((r) => r.where).sort()).toEqual([...REWRITTEN_KEYS].sort())
    expect(statusRewrites.map((r) => r.where).sort()).toEqual([...LAB_STATUSES].sort())
    // Every other statement is not an UPDATE of a text: no INSERT, DELETE or DDL rides along.
    const others = SQL.filter((s) => !TEMPLATE_REWRITE.test(s) && !STATUS_REWRITE.test(s))
    expect(others).toEqual([])
    // Each key is rewritten once: a text that two statements could both match would be changed twice.
    expect(new Set(templateRewrites.map((r) => r.where)).size).toBe(templateRewrites.length)
  })

  it('covers every patient-facing key of the registry except the one no migration wrote', () => {
    const patientFacing = (Object.keys(SMS_TEMPLATE_REGISTRY) as SmsTemplateKey[]).filter((key) =>
      /^(lab_status|appointment|crm|patient|payment|payment_plan):/.test(key)
    )
    const rewritten = new Set(templateRewrites.map((r) => r.where))
    expect(patientFacing.filter((key) => !rewritten.has(key))).toEqual(['crm:appointment_reminder'])
    // A rewritten key is a key of the registry: a typo here would match no row and change nothing.
    for (const key of rewritten) expect(Object.keys(SMS_TEMPLATE_REGISTRY), key).toContain(key)
  })

  it('a second run matches nothing: no new text is the old text of any UPDATE', () => {
    const olds = new Set([...templateRewrites, ...statusRewrites].map((r) => r.from))
    for (const r of [...templateRewrites, ...statusRewrites]) {
      expect(olds.has(r.to), `${r.where} would be rewritten again`).toBe(false)
    }
  })

  it('read for an adult, each new text is the old text: the words an adult reads do not change', () => {
    for (const r of [...templateRewrites, ...statusRewrites]) {
      expect(readForAnAdult(r.to), r.where).toBe(r.from)
    }
  })

  it('each new text can be filled by the sender of its own template', () => {
    for (const r of templateRewrites) {
      expect(unsupportedPlaceholders(r.where, r.to), r.where).toEqual([])
    }
  })

  it('a lab status gets the very text its template gets', () => {
    for (const status of LAB_STATUSES) {
      const onTemplate = templateRewrites.find((r) => r.where === `lab_status:${status}`)
      const onStatus = statusRewrites.find((r) => r.where === status)
      expect(onStatus?.to, status).toBe(onTemplate?.to)
      expect(onStatus?.from, status).toBe(onTemplate?.from)
    }
  })

  it('the header says why, and that it is deployed outside clinic hours', () => {
    const header = readFileSync(join(MIGRATIONS, FILE), 'utf8').split('\n').slice(0, 60).join('\n')
    expect(header).toMatch(/guardian/i)
    expect(header).toMatch(/outside clinic hours/i)
    // The trap: the image serving between `migrate` and `up -d` is the old one.
    expect(header).toMatch(/old image/i)
    expect(header).toMatch(/never roll the image back|roll forward/i)
  })
})

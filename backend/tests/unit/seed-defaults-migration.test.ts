/**
 * Migration 0236 — a new system starts ready (production walk, Task 4.4: P1-09, P1-14, P1-12,
 * P1-13). DB-free: these tests read the SQL and the journal.
 *
 * The migration is written for a fresh production database, but it also runs on databases that
 * already hold these rows (the walk's), so:
 *   - every INSERT is skipped where the row, or an equivalent one, already exists;
 *   - a shipped text is rewritten only while it is EXACTLY the text an older migration wrote, so an
 *     administrator's edit is never touched and a second run changes nothing;
 *   - each new text was the registry's (`SMS_TEMPLATE_REGISTRY`, @denel/utils), the one place the
 *     senders take their defaults from. Task 8.9's migration 0244 rewords those texts again, so the
 *     registry has moved on: each new text is now compared with the text 0244 expects to find.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SMS_TEMPLATE_REGISTRY, type SmsTemplateKey, toLookupSlug } from '@denel/utils'
import { describe, expect, it } from 'vitest'
import { METHOD_TO_CODE } from '../../src/lib/channel-accounts'

const MIGRATIONS = resolve(__dirname, '../../migrations')
const FILE = '0236_new_system_defaults.sql'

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

const SQL = statements(FILE)
const insertsInto = (table: string) => SQL.filter((s) => s.startsWith(`INSERT INTO "${table}"`))

/** The `FROM (VALUES (…), (…)) AS v (…)` rows of an INSERT … SELECT, each as its texts. */
function valueRows(insert: string): string[][] {
  const list = insert.match(/FROM \(VALUES (.*?)\) AS v \(/)?.[1] ?? ''
  return [...list.matchAll(/\(((?:'(?:[^']|'')*'|[^()'])*)\)/g)].map((m) => literals(m[1]))
}

// ── The texts the older migrations shipped ──────────────────────────────────

/** key → text, from a migration's `INSERT INTO "reminder_templates" ("name", "messageTemplate", "key") SELECT …`. */
function seededTemplates(file: string): Map<string, string> {
  const seeded = new Map<string, string>()
  for (const s of statements(file)) {
    const insert = s.match(
      /^INSERT INTO "reminder_templates" \("name", "messageTemplate", "key"\) SELECT (.*?) WHERE /
    )
    if (!insert) continue
    const [, text, key] = literals(insert[1])
    seeded.set(key, text)
  }
  return seeded
}

/** status → text, from 0165's `UPDATE "lab_case_statuses" SET "smsTemplate" = … WHERE "name" = …`. */
function seededStatusTexts(file: string): Map<string, string> {
  const seeded = new Map<string, string>()
  for (const s of statements(file)) {
    const update = s.match(
      /^UPDATE "lab_case_statuses" SET "smsTemplate" = '((?:[^']|'')*)' WHERE "name" = '(\w+)';?$/
    )
    if (update) seeded.set(update[2], unquote(update[1]))
  }
  return seeded
}

// ── 0236's rewrites ─────────────────────────────────────────────────────────

const TEMPLATE_REWRITE =
  /^UPDATE "reminder_templates" SET "messageTemplate" = '((?:[^']|'')*)', "updatedAt" = now\(\) WHERE "key" = '([\w:]+)' AND "messageTemplate" = '((?:[^']|'')*)';?$/
const STATUS_REWRITE =
  /^UPDATE "lab_case_statuses" SET "smsTemplate" = '((?:[^']|'')*)', "updatedAt" = now\(\) WHERE "name" = '(\w+)' AND "smsTemplate" = '((?:[^']|'')*)';?$/

type Rewrite = { where: string; from: string; to: string }

function rewrites(form: RegExp): Rewrite[] {
  return SQL.flatMap((s) => {
    const m = s.match(form)
    return m ? [{ to: unquote(m[1]), where: m[2], from: unquote(m[3]) }] : []
  })
}

/**
 * Task 8.9: migration 0244 rewords these same texts once more (a child's text names its reader), so what
 * 0236 leaves in a store is no longer the registry's default: it is the text 0244 expects to find. These
 * are 0244's "old texts" by key / by lab status (the registry's own words are compared in
 * child-text-greeting-migration.test.ts).
 */
const NEXT_FILE = '0244_child_text_greeting.sql'
function oldTextsOfNext(form: RegExp): Map<string, string> {
  const found = new Map<string, string>()
  for (const s of statements(NEXT_FILE)) {
    const m = s.match(form)
    if (m) found.set(m[2], unquote(m[3]))
  }
  return found
}
const NEXT_TEMPLATE_OLD = oldTextsOfNext(TEMPLATE_REWRITE)
const NEXT_STATUS_OLD = oldTextsOfNext(STATUS_REWRITE)

/** Every UPDATE names the exact old text: an edited text is never touched, a re-run matches nothing. */
function expectEveryUpdateToMatchTheOldText() {
  const updates = SQL.filter((s) => s.startsWith('UPDATE '))
  const loose = updates.filter((s) => !TEMPLATE_REWRITE.test(s) && !STATUS_REWRITE.test(s))
  expect(loose, `an UPDATE without the exact old text:\n${loose.join('\n')}`).toEqual([])
  expect(updates.length).toBe(18)
}

const LAB_STATUSES = [
  'sent',
  'in_progress',
  'received',
  'ready_for_insertion',
  'delayed',
  'cancelled',
]
const RESPELLED = [
  'patient:welcome',
  'appointment:scheduled',
  'appointment:confirm_link',
  'payment:confirmation',
  'payment:with_balance',
  'payment_plan:created',
]

describe('migration 0236 — a new system starts ready', () => {
  it('seeds the four payment methods with accounts 1000 / 1020 / 1030 / 1010', () => {
    const inserts = insertsInto('payment_methods')
    expect(inserts).toHaveLength(1)
    expect(inserts[0]).toMatch(
      /^INSERT INTO "payment_methods" \("name", "displayName", "isActive", "glAccountCode"\) SELECT v\.n, v\.d, true, v\.g FROM \(VALUES .*\) AS v \(n, d, g\) /
    )
    expect(valueRows(inserts[0])).toEqual([
      ['cash', 'Cash', '1000'],
      ['mobile_money', 'Mobile Money', '1020'],
      ['card_pos', 'Card / POS', '1030'],
      ['bank_transfer', 'Bank Transfer', '1010'],
    ])
  })

  it('every default INSERT is guarded against an existing row', () => {
    const inserts = SQL.filter((s) => s.startsWith('INSERT INTO '))
    // The payment methods, the appointment types, the reminder template and its stage.
    expect(inserts).toHaveLength(4)
    for (const insert of inserts) {
      const table = insert.match(/^INSERT INTO "(\w+)"/)?.[1]
      expect(insert, table).toMatch(new RegExp(`NOT EXISTS \\(SELECT 1 FROM "${table}"`))
    }

    // A method is skipped when one has its name, written as a slug ("Mobile Money" is
    // `mobile_money`), or posts to its account — the one an administrator pinned (`hubtel_pos` on
    // 1030), or, for an older row with none (data from before 0212), the account its canonical slug
    // posts to (`momo` → 1020): either is the clinic's channel already (review I3).
    const [methods] = insertsInto('payment_methods')
    expect(methods).toContain(
      `WHERE NOT EXISTS (SELECT 1 FROM "payment_methods" p WHERE btrim(regexp_replace(lower(p."name"), '[^a-z0-9]+', '_', 'g'), '_') = v.n OR coalesce(p."glAccountCode", CASE btrim(regexp_replace(lower(p."name"), '[^a-z0-9]+', '_', 'g'), '_') WHEN `
    )
    expect(methods).toMatch(/ END\) = v\.g\) ON CONFLICT \("name"\) DO NOTHING;?$/)
    // A type is skipped when its name or its display name, written as a slug, is the default's:
    // an older screen's `follow-up` is `follow_up`.
    const [types] = insertsInto('appointment_types')
    expect(types).toContain(
      `WHERE NOT EXISTS (SELECT 1 FROM "appointment_types" t WHERE btrim(regexp_replace(lower(t."name"), '[^a-z0-9]+', '_', 'g'), '_') = v.n OR btrim(regexp_replace(lower(coalesce(t."displayName", t."name")), '[^a-z0-9]+', '_', 'g'), '_') = v.n)`
    )
    // Two saves at once cannot double a name either.
    for (const insert of [methods, types])
      expect(insert).toMatch(/ ON CONFLICT \("name"\) DO NOTHING;?$/)

    const [template] = insertsInto('reminder_templates')
    expect(template).toContain(
      `WHERE NOT EXISTS (SELECT 1 FROM "reminder_templates" WHERE "key" = 'appointment:reminder')`
    )
  })

  it("the guard's slug → account map is exactly METHOD_TO_CODE (lib/channel-accounts.ts)", () => {
    // The payment posting falls back to this map for a row with no account of its own; the guard
    // must read such a row the same way.
    const [methods] = insertsInto('payment_methods')
    const caseMap = Object.fromEntries(
      [...methods.matchAll(/WHEN '(\w+)' THEN '(\d+)'/g)].map((m) => [m[1], m[2]])
    )
    expect(caseMap).toEqual(METHOD_TO_CODE)
  })

  it('every seeded name equals toLookupSlug of its display name', () => {
    for (const table of ['payment_methods', 'appointment_types']) {
      const rows = valueRows(insertsInto(table)[0])
      expect(rows.length, table).toBeGreaterThan(0)
      for (const [name, displayName] of rows) expect(toLookupSlug(displayName), table).toBe(name)
    }
  })

  it('seeds the five appointment types with these colours', () => {
    const inserts = insertsInto('appointment_types')
    expect(inserts).toHaveLength(1)
    expect(inserts[0]).toMatch(
      /^INSERT INTO "appointment_types" \("name", "displayName", "colour", "isActive"\) SELECT v\.n, v\.d, v\.c, true FROM \(VALUES .*\) AS v \(n, d, c\) /
    )
    expect(valueRows(inserts[0])).toEqual([
      ['consultation', 'Consultation', '#3B82F6'],
      ['check_up', 'Check-up', '#22C55E'],
      ['treatment', 'Treatment', '#F59E0B'],
      ['follow_up', 'Follow-up', '#8B5CF6'],
      ['emergency', 'Emergency', '#EF4444'],
    ])
  })

  it('the default stage is type NULL, before_appointment, 24 hours, and only when no default before-appointment stage exists', () => {
    // The plain reminder (no link — owner, OQ-4a), keyed so the registry knows its placeholders.
    const templates = insertsInto('reminder_templates')
    expect(templates).toHaveLength(1)
    const [template] = templates
    expect(template).toMatch(
      /^INSERT INTO "reminder_templates" \("name", "messageTemplate", "key"\) SELECT .* WHERE /
    )
    expect(literals(template.slice(0, template.indexOf(' WHERE ')))).toEqual([
      SMS_TEMPLATE_REGISTRY['appointment:reminder'].label,
      // Task 8.9: what 0244 expects to find (the registry's own text is newer than this migration).
      NEXT_TEMPLATE_OLD.get('appointment:reminder'),
      'appointment:reminder',
    ])
    expect(SMS_TEMPLATE_REGISTRY['appointment:reminder'].label).toBe('Appointment — Reminder')

    const stages = insertsInto('appointment_type_reminders')
    expect(stages).toHaveLength(1)
    const [stage] = stages
    // Every appointment type (NULL), 24 hours before, that template, active.
    expect(stage).toContain(
      `INSERT INTO "appointment_type_reminders" ("appointmentTypeId", "triggerType", "offsetHours", "templateId", "isActive") SELECT NULL::uuid, 'before_appointment', 24, t."id", true FROM "reminder_templates" t WHERE t."key" = 'appointment:reminder' AND NOT EXISTS (`
    )
    // Only when no default before-appointment stage exists at all — at any hour, on any template,
    // active or not (audit 2, L2-8). The walk's database has one on another template; a database
    // with a default 48-hour stage used to get the 24-hour one on top, and every patient two texts.
    const guard = stage.match(/NOT EXISTS \((SELECT 1 FROM "appointment_type_reminders" r [^)]*)\)/)
    expect(guard?.[1]).toBe(
      `SELECT 1 FROM "appointment_type_reminders" r WHERE r."appointmentTypeId" IS NULL AND r."triggerType" = 'before_appointment'`
    )
    expect(guard?.[1]).not.toMatch(/offsetHours|templateId|isActive/)
    // The stage reads the template, so the template is added first.
    expect(SQL.indexOf(template)).toBeLessThan(SQL.indexOf(stage))
  })

  it("each lab UPDATE's old text appears verbatim in 0169 / 0165 and the new text is the old with {clinicName}", () => {
    expectEveryUpdateToMatchTheOldText()
    const shipped0169 = seededTemplates('0169_sms_template_keys.sql')
    const shipped0165 = seededStatusTexts('0165_lab_stage_sms_templates.sql')
    const templateRewrites = rewrites(TEMPLATE_REWRITE)
    const statusRewrites = rewrites(STATUS_REWRITE)
    expect(statusRewrites.map((r) => r.where).sort()).toEqual([...LAB_STATUSES].sort())

    for (const status of LAB_STATUSES) {
      const key = `lab_status:${status}` as SmsTemplateKey
      const template = templateRewrites.filter((r) => r.where === key)
      expect(template, key).toHaveLength(1)
      expect(template[0].from, key).toBe(shipped0169.get(key))
      expect(template[0].from, key).toMatch(/ - Framada Dental$/)
      expect(template[0].to, key).toBe(
        template[0].from.replace(/ - Framada Dental$/, ' - {clinicName}')
      )
      // …which is the text 0244 expects to find (Task 8.9), not the registry's newer default.
      expect(template[0].to, key).toBe(NEXT_TEMPLATE_OLD.get(key))

      const onStatus = statusRewrites.filter((r) => r.where === status)
      expect(onStatus, status).toHaveLength(1)
      expect(onStatus[0].from, status).toBe(shipped0165.get(status))
      expect(onStatus[0].to, status).toBe(
        onStatus[0].from.replace(/ - Framada Dental$/, ' - {clinicName}')
      )
      expect(onStatus[0].to, status).toBe(NEXT_STATUS_OLD.get(status))
    }
  })

  it("each respelling's old text appears verbatim in 0173 and the new text is the text 0244 expects to find", () => {
    expectEveryUpdateToMatchTheOldText()
    const shipped0173 = seededTemplates('0173_sms_system_templates.sql')
    const respellings = rewrites(TEMPLATE_REWRITE).filter((r) => !r.where.startsWith('lab_status:'))
    expect(respellings.map((r) => r.where).sort()).toEqual([...RESPELLED].sort())

    for (const r of respellings) {
      expect(r.from, r.where).toBe(shipped0173.get(r.where))
      // The new text is the one 0244 expects to find (Task 8.9), not the registry's newer default.
      expect(r.to, r.where).toBe(NEXT_TEMPLATE_OLD.get(r.where))
      expect(r.to, r.where).not.toBe(r.from)
    }
  })

  it('the journal has idx 236 with a later `when` than 0235', () => {
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{
        idx: number
        version: string
        when: number
        tag: string
        breakpoints: boolean
      }>
    }
    const at = journal.entries.findIndex((e) => e.tag === '0236_new_system_defaults')
    const previous = journal.entries.findIndex((e) => e.tag === '0235_payment_sms_sends')
    expect(journal.entries[at]).toEqual({
      idx: 236,
      version: '7',
      when: 1791176400000,
      tag: '0236_new_system_defaults',
      breakpoints: true,
    })
    expect(at).toBe(previous + 1)
    expect(journal.entries[at].when).toBeGreaterThan(journal.entries[previous].when)
  })
})

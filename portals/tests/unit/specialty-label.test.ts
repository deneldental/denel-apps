/**
 * The specialty a screen shows is its display name (walk problem P1-18).
 *
 * `specialists.specialty` stores the lookup's key (`general_dentistry`); the Specialists list and
 * page printed it as it was while the picker showed "General Dentistry". `specialtyLabel` turns the
 * stored key into the name a person reads. The lookup lists ACTIVE rows only, so a specialist who
 * still carries a retired key gets a readable name made from the key itself.
 *
 * The last block reads the screens that show a specialty and fails when one prints the stored key
 * again; the specialists list has its own rendered test (specialists-list-page.test.tsx).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { specialtyLabel } from '@/features/specialists/specialty-label'

const OPTIONS = [
  { name: 'general_dentistry', displayName: 'General Dentistry' },
  { name: 'oral_surgery', displayName: 'Oral & Maxillofacial Surgery' },
  { name: 'implantology', displayName: null },
]

describe('specialtyLabel', () => {
  it('shows the display name, never the code', () => {
    expect(specialtyLabel('general_dentistry', OPTIONS)).toBe('General Dentistry')
    expect(specialtyLabel('oral_surgery', OPTIONS)).toBe('Oral & Maxillofacial Surgery')
  })

  it('falls back to a readable name for a retired specialty', () => {
    expect(specialtyLabel('paediatric_dentistry', OPTIONS)).toBe('Paediatric Dentistry')
    expect(specialtyLabel('general_dentistry', [])).toBe('General Dentistry')
  })

  it('falls back the same way when the option has no display name', () => {
    expect(specialtyLabel('implantology', OPTIONS)).toBe('Implantology')
    expect(specialtyLabel('implantology', [{ name: 'implantology', displayName: '  ' }])).toBe(
      'Implantology'
    )
  })

  it('leaves a name that is already words as it was typed', () => {
    expect(specialtyLabel('Dental Technician', [])).toBe('Dental Technician')
    expect(specialtyLabel('TMJ_clinic', [])).toBe('TMJ Clinic')
  })

  it('is null when there is no specialty to show', () => {
    expect(specialtyLabel(null, OPTIONS)).toBeNull()
    expect(specialtyLabel(undefined, OPTIONS)).toBeNull()
    expect(specialtyLabel('', OPTIONS)).toBeNull()
    expect(specialtyLabel('   ', OPTIONS)).toBeNull()
  })
})

// ── No screen prints the stored key ──────────────────────────────────────────

const SCREENS = [
  'src/features/specialists/pages/index.tsx',
  'src/features/specialists/pages/detail.tsx',
  'src/features/analytics/pages/specialist.tsx',
  'src/features/kiosk/pages/index.tsx',
]

/** A JSX value that is a bare `x.specialty`, alone or with a fallback: `{r.specialty || '…'}`, `value={s.specialty}`. */
const RAW_SPECIALTY = /\{\s*[\w.?]+\.specialty\s*(?:\}|\?\?|\|\|)/

function printsRawSpecialty(source: string): string[] {
  return source
    .split('\n')
    .map((line, i) => ({ line: i + 1, text: line }))
    .filter(({ text }) => !text.trim().startsWith('//') && RAW_SPECIALTY.test(text))
    .map(({ line, text }) => `${line}: ${text.trim()}`)
}

describe('no specialist screen prints the stored specialty key', () => {
  it('the scan itself can see each kind of fault (so it cannot go blind)', () => {
    const bad = [
      "{r.specialty || 'Specialisation not set'}",
      '<p className="x">{specialist.specialty}</p>',
      '<Field label="Specialisation" value={specialist.specialty} />',
      "<td>{row.specialty ?? '—'}</td>",
      '({s.specialty})',
      '{op.specialty ||',
    ]
    for (const source of bad) expect(printsRawSpecialty(source), source).not.toHaveLength(0)

    const fine = [
      "{specialtyName(r.specialty) ?? 'Specialisation not set'}",
      '<Field label="Specialisation" value={specialtyName(specialist.specialty)} />',
      '{specialist.specialty && (',
      '{specialtyLabel(op.specialty, []) ||',
      '// {r.specialty} is what this replaced',
    ]
    for (const source of fine) expect(printsRawSpecialty(source), source).toHaveLength(0)
  })

  it.each(SCREENS)('%s asks for the display name', (path) => {
    const source = readFileSync(resolve(__dirname, '../..', path), 'utf8')
    expect(printsRawSpecialty(source)).toEqual([])
    // …and does so through the shared helper, not a copy of it.
    expect(source).toMatch(/specialty-label'/)
  })
})

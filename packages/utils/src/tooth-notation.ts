/**
 * Tooth numbering as displayed. Every table stores FDI (11–48); the clinic
 * chooses how numbers are shown (Settings → Clinical → Charting Preferences,
 * `clinical:charting_preferences.notationSystem`; settings-domain-audit S5-B).
 *
 *   fdi        11–18 / 21–28 / 31–38 / 41–48 (quadrant + position)
 *   universal  1–32 clockwise from the upper-right third molar
 *   palmer     quadrant + 1–8 from the midline, written UR6 / UL1 / LL3 / LR8
 *
 * Anything that is not a permanent FDI number (deciduous 51–85, 0, free text
 * from an older record) is shown as it is.
 */

export type ToothNotation = 'fdi' | 'universal' | 'palmer'

export const TOOTH_NOTATIONS: readonly ToothNotation[] = ['fdi', 'universal', 'palmer']

export const TOOTH_NOTATION_LABELS: Record<ToothNotation, string> = {
  fdi: 'FDI',
  universal: 'Universal',
  palmer: 'Palmer',
}

export function isToothNotation(value: unknown): value is ToothNotation {
  return typeof value === 'string' && (TOOTH_NOTATIONS as readonly string[]).includes(value)
}

/** True for a permanent-dentition FDI number (quadrants 1–4, positions 1–8). */
export function isPermanentFdi(tooth: number): boolean {
  if (!Number.isInteger(tooth)) return false
  const quadrant = Math.floor(tooth / 10)
  const position = tooth % 10
  return quadrant >= 1 && quadrant <= 4 && position >= 1 && position <= 8
}

export function fdiToUniversal(tooth: number): number | null {
  if (!isPermanentFdi(tooth)) return null
  const quadrant = Math.floor(tooth / 10)
  const position = tooth % 10
  switch (quadrant) {
    case 1:
      return 9 - position // 18 → 1 … 11 → 8
    case 2:
      return 8 + position // 21 → 9 … 28 → 16
    case 3:
      return 25 - position // 38 → 17 … 31 → 24
    default:
      return 24 + position // 41 → 25 … 48 → 32
  }
}

/** The inverse of `fdiToUniversal`: Universal 1–32 → the FDI number; null for anything else. */
export function universalToFdi(tooth: number): number | null {
  if (!Number.isInteger(tooth) || tooth < 1 || tooth > 32) return null
  if (tooth <= 8) return 19 - tooth // 1 → 18 … 8 → 11
  if (tooth <= 16) return 12 + tooth // 9 → 21 … 16 → 28
  if (tooth <= 24) return 55 - tooth // 17 → 38 … 24 → 31
  return 16 + tooth // 25 → 41 … 32 → 48
}

/** A tooth as a stored row can hold it — a number or the text of one — else null. */
function toothNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) ? value : null
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
  return null
}

/**
 * The teeth of a case-stage dental chart as FDI numbers (the chart stores FDI since Task 8.14).
 *
 * A chart saved from then on carries `notation: 'fdi'` and its numbers are FDI as they are. A chart
 * with no marker was saved before, in Universal 1–32 (`['30']` is FDI 46). Universal overlaps FDI
 * (11–18, 21–28 and 31–32 are numbers in both), so no stored row can be rewritten by looking at its
 * numbers: the marker alone decides, and anything but `'fdi'` leaves the row Universal. A value that
 * is not a tooth of that spelling is dropped, never thrown on; the chart holds permanent teeth only.
 */
export function chartTeethAsFdi(
  chart: { notation?: unknown },
  teeth: ReadonlyArray<string | number>
): number[] {
  if (!Array.isArray(teeth)) return []
  const asStored = chart?.notation === 'fdi'
  const fdi: number[] = []
  for (const value of teeth) {
    const tooth = toothNumber(value)
    if (tooth === null) continue
    if (asStored) {
      if (isPermanentFdi(tooth)) fdi.push(tooth)
    } else {
      const converted = universalToFdi(tooth)
      if (converted !== null) fdi.push(converted)
    }
  }
  return fdi
}

const PALMER_QUADRANTS: Record<number, string> = { 1: 'UR', 2: 'UL', 3: 'LL', 4: 'LR' }

export function fdiToPalmer(tooth: number): string | null {
  if (!isPermanentFdi(tooth)) return null
  return `${PALMER_QUADRANTS[Math.floor(tooth / 10)]}${tooth % 10}`
}

/** The label to print for a stored FDI number under the chosen notation. */
export function formatTooth(
  tooth: number | string | null | undefined,
  notation: ToothNotation = 'fdi'
): string {
  if (tooth === null || tooth === undefined || tooth === '') return ''
  const n = typeof tooth === 'number' ? tooth : Number(tooth)
  if (!isPermanentFdi(n)) return String(tooth)
  if (notation === 'universal') return String(fdiToUniversal(n))
  if (notation === 'palmer') return fdiToPalmer(n) ?? String(n)
  return String(n)
}

export function formatTeeth(
  teeth: ReadonlyArray<number | string>,
  notation: ToothNotation = 'fdi',
  separator = ', '
): string {
  return teeth.map((t) => formatTooth(t, notation)).join(separator)
}

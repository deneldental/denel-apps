import { describe, expect, it } from 'vitest'
import {
  chartTeethAsFdi,
  fdiToPalmer,
  fdiToUniversal,
  formatTeeth,
  formatTooth,
  isPermanentFdi,
  universalToFdi,
} from './tooth-notation'

/**
 * settings-domain-audit S5-B (clinical): every table stores FDI; the clinic
 * chooses how tooth numbers are displayed. This is the one mapping.
 */
describe('isPermanentFdi', () => {
  it('accepts quadrants 1–4, positions 1–8 only', () => {
    expect(isPermanentFdi(11)).toBe(true)
    expect(isPermanentFdi(48)).toBe(true)
    expect(isPermanentFdi(19)).toBe(false)
    expect(isPermanentFdi(50)).toBe(false)
    expect(isPermanentFdi(55)).toBe(false) // deciduous
    expect(isPermanentFdi(0)).toBe(false)
    expect(isPermanentFdi(1.5)).toBe(false)
  })
})

describe('fdiToUniversal', () => {
  it('numbers 1–32 clockwise from the upper-right third molar', () => {
    expect(fdiToUniversal(18)).toBe(1)
    expect(fdiToUniversal(11)).toBe(8)
    expect(fdiToUniversal(21)).toBe(9)
    expect(fdiToUniversal(28)).toBe(16)
    expect(fdiToUniversal(38)).toBe(17)
    expect(fdiToUniversal(31)).toBe(24)
    expect(fdiToUniversal(41)).toBe(25)
    expect(fdiToUniversal(48)).toBe(32)
  })

  it('covers all 32 teeth exactly once', () => {
    const all = [1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6, 7, 8].map((p) => q * 10 + p))
    const universal = all.map((t) => fdiToUniversal(t))
    expect([...new Set(universal)].length).toBe(32)
    expect(Math.min(...(universal as number[]))).toBe(1)
    expect(Math.max(...(universal as number[]))).toBe(32)
  })

  it('is null for anything that is not a permanent FDI number', () => {
    expect(fdiToUniversal(55)).toBeNull()
  })
})

describe('fdiToPalmer', () => {
  it('writes quadrant + position from the midline', () => {
    expect(fdiToPalmer(16)).toBe('UR6')
    expect(fdiToPalmer(21)).toBe('UL1')
    expect(fdiToPalmer(36)).toBe('LL6')
    expect(fdiToPalmer(47)).toBe('LR7')
    expect(fdiToPalmer(64)).toBeNull()
  })
})

describe('formatTooth / formatTeeth', () => {
  it('formats by notation and passes FDI through', () => {
    expect(formatTooth(16)).toBe('16')
    expect(formatTooth(16, 'fdi')).toBe('16')
    expect(formatTooth(16, 'universal')).toBe('3')
    expect(formatTooth(16, 'palmer')).toBe('UR6')
  })

  it('shows non-permanent or free-text values as they are', () => {
    expect(formatTooth(55, 'universal')).toBe('55')
    expect(formatTooth('x', 'palmer')).toBe('x')
    expect(formatTooth(null)).toBe('')
    expect(formatTooth(undefined, 'universal')).toBe('')
  })

  it('joins lists', () => {
    expect(formatTeeth([16, 26], 'universal')).toBe('3, 14')
    expect(formatTeeth([16, 26], 'palmer', ' / ')).toBe('UR6 / UL6')
  })
})

/** Every permanent FDI number, 11–18 / 21–28 / 31–38 / 41–48. */
const ALL_FDI = [1, 2, 3, 4].flatMap((q) => [1, 2, 3, 4, 5, 6, 7, 8].map((p) => q * 10 + p))

describe('universalToFdi', () => {
  it('universalToFdi inverts fdiToUniversal for all 32', () => {
    for (const fdi of ALL_FDI) {
      expect(universalToFdi(fdiToUniversal(fdi) as number)).toBe(fdi)
    }
    for (let universal = 1; universal <= 32; universal++) {
      expect(fdiToUniversal(universalToFdi(universal) as number)).toBe(universal)
    }
  })

  it('numbers the corners of each quadrant', () => {
    expect(universalToFdi(1)).toBe(18)
    expect(universalToFdi(8)).toBe(11)
    expect(universalToFdi(9)).toBe(21)
    expect(universalToFdi(16)).toBe(28)
    expect(universalToFdi(17)).toBe(38)
    expect(universalToFdi(24)).toBe(31)
    expect(universalToFdi(25)).toBe(41)
    expect(universalToFdi(32)).toBe(48)
  })

  it('is null for anything that is not Universal 1–32', () => {
    for (const bad of [0, 33, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(universalToFdi(bad)).toBeNull()
    }
  })
})

/**
 * Task 8.14 (P2-10): the case dental chart stores FDI and marks the row `notation: 'fdi'`; a row with
 * no marker was saved before and holds Universal numbers. Universal 1–32 overlaps FDI (11–18, 21–28,
 * 31–32), so only the marker can tell the two apart.
 */
describe('chartTeethAsFdi', () => {
  it("unmarked ['30'] reads as 46", () => {
    expect(chartTeethAsFdi({}, ['30'])).toEqual([46])
    expect(
      chartTeethAsFdi({ notation: undefined }, ['1', '8', '9', '16', '17', '24', '25', '32'])
    ).toEqual([18, 11, 21, 28, 38, 31, 41, 48])
  })

  it("marked ['11'] stays 11", () => {
    expect(chartTeethAsFdi({ notation: 'fdi' }, ['11'])).toEqual([11])
    expect(chartTeethAsFdi({ notation: 'fdi' }, ['46', '21', '38'])).toEqual([46, 21, 38])
  })

  it('the marker alone decides: the same text is another tooth with and without it', () => {
    expect(chartTeethAsFdi({}, ['11'])).toEqual([23])
    expect(chartTeethAsFdi({ notation: 'fdi' }, ['11'])).toEqual([11])
    expect(chartTeethAsFdi({}, ['31'])).toEqual([47])
    expect(chartTeethAsFdi({ notation: 'fdi' }, ['31'])).toEqual([31])
  })

  it('a marker that is not "fdi" leaves the row Universal, as an unmarked one', () => {
    for (const notation of ['universal', 'palmer', 'FDI', 46, null, true]) {
      expect(chartTeethAsFdi({ notation }, ['30'])).toEqual([46])
    }
  })

  it('takes numbers as well as text', () => {
    expect(chartTeethAsFdi({}, [30, '30'])).toEqual([46, 46])
    expect(chartTeethAsFdi({ notation: 'fdi' }, [46, '46'])).toEqual([46, 46])
  })

  it('round-trips every tooth through the Universal spelling an old chart used', () => {
    for (const fdi of ALL_FDI) {
      expect(chartTeethAsFdi({}, [String(fdiToUniversal(fdi))])).toEqual([fdi])
      expect(chartTeethAsFdi({ notation: 'fdi' }, [String(fdi)])).toEqual([fdi])
    }
  })

  it('an unknown value is dropped', () => {
    expect(
      chartTeethAsFdi({}, ['0', '33', '99', 'x', '', ' ', '4.6', '1e1', '0x1E', '30'])
    ).toEqual([46])
    expect(
      chartTeethAsFdi({ notation: 'fdi' }, ['19', '30', '50', '55', '99', 'UR6', '11'])
    ).toEqual([11])
  })

  it('never throws on what a stored row can hold', () => {
    const junk = [null, undefined, {}, [], [30], true, Number.NaN, -3, 2.5, 'teeth-46']
    expect(chartTeethAsFdi({}, junk as never)).toEqual([])
    expect(chartTeethAsFdi({ notation: 'fdi' }, junk as never)).toEqual([])
    for (const notArray of [null, undefined, 'x', 30, {}]) {
      expect(chartTeethAsFdi({}, notArray as never)).toEqual([])
    }
    expect(chartTeethAsFdi(null as never, ['30'])).toEqual([46])
    expect(chartTeethAsFdi(undefined as never, ['30'])).toEqual([46])
  })
})

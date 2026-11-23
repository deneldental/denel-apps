/**
 * Follow-up M-8 — `csvAmountToPesewas`, the one strict reader of an Amount cell (lib/csv-amount.ts).
 *
 * Financial Records' import and Ledger Adjustments' two CSV imports used `parseFloat`, which reads
 * "1,234.50" as 1 and "12 GHS" as 12. The cell is now read whole or not at all: a plain amount in cedis
 * with at most two decimals (optionally with Anglo thousands commas) becomes whole pesewas, and every
 * other shape is null, for the caller to list against its row.
 */
import { describe, expect, it } from 'vitest'
import { csvAmountToPesewas } from '../../src/lib/csv-amount'

/** The no-break space a spreadsheet can leave around a number: `trim` removes it. */
const NBSP = String.fromCharCode(0xa0)

describe('csvAmountToPesewas: what is an amount', () => {
  it.each([
    // digits, with up to two decimals
    ['500', 50000],
    ['500.00', 50000],
    ['12.5', 1250],
    ['12.34', 1234],
    ['0.01', 1],
    ['0.05', 5],
    ['00012.30', 1230],
    // a bare decimal
    ['.5', 50],
    ['.50', 50],
    ['.05', 5],
    // zero is an amount; whether a door takes it is the door's rule
    ['0', 0],
    ['0.00', 0],
    ['.00', 0],
    // the Anglo thousands form, with or without decimals
    ['1,234', 123400],
    ['1,234.5', 123450],
    ['1,234.50', 123450],
    ['12,345,678.9', 1234567890],
    ['1,234,567.00', 123456700],
    ['999,999,999.99', 99999999999],
    // floating point: these are not whole pesewas until they are rounded, never truncated
    ['19.99', 1999],
    ['4.35', 435],
    ['1.15', 115],
    ['8.2', 820],
    // the ends of the cell are trimmed
    [' 12.34 ', 1234],
    ['\t12.34\n', 1234],
    [`${NBSP}12.34${NBSP}`, 1234],
    // the size is the door's check: a big amount is still an amount here
    ['2147483647', 214748364700],
    ['99999999999', 9999999999900],
  ])('%j is %i pesewas', (cell, pesewas) => {
    expect(csvAmountToPesewas(cell)).toBe(pesewas)
  })
})

describe('csvAmountToPesewas: what is not an amount', () => {
  it.each([
    // empty
    [''],
    ['   '],
    // a letter or a currency word anywhere
    ['abc'],
    ['12 GHS'],
    ['12GHS'],
    ['GHS 12'],
    ['GHS12'],
    ['12 cedis'],
    ['GH₵12'],
    ['₵12'],
    ['1O0'],
    ['NaN'],
    ['Infinity'],
    // a sign
    ['-5'],
    ['+5'],
    ['--5'],
    ['-0'],
    ['(5.00)'],
    // exponent and hex
    ['1e3'],
    ['1E3'],
    ['0x10'],
    // the European form
    ['1.234,50'],
    ['1.234,5'],
    ['12,50'],
    ['1 234,50'],
    // a space inside
    ['1 234'],
    ['1 234.50'],
    ['12 34'],
    ['12. 5'],
    // more than two decimals
    ['12.345'],
    ['0.001'],
    ['1,234.567'],
    ['.123'],
    // a comma that is not a thousands separator
    ['1,23'],
    ['1,2345'],
    ['12,34'],
    ['1234,567'],
    [',234'],
    ['1,234,'],
    ['1,,234'],
    ['1,234,5'],
    [','],
    // a dot that is not a decimal point
    ['5.'],
    ['.'],
    ['..5'],
    ['1..5'],
    ['12.3.4'],
    ['1,234.5.0'],
    // digits that are not 0-9
    ['١٢٣'],
    ['１２３'],
  ])('%j is not an amount', (cell) => {
    expect(csvAmountToPesewas(cell)).toBeNull()
  })

  it('a cell too long for a number to hold is no amount', () => {
    expect(csvAmountToPesewas('9'.repeat(400))).toBeNull()
  })

  it.each([
    [undefined],
    [null],
    [12.5],
    [0],
    [{}],
    [[]],
    [true],
  ])('a value that is not text (%j) is not an amount: a CSV cell is always text', (value) => {
    expect(csvAmountToPesewas(value)).toBeNull()
  })
})

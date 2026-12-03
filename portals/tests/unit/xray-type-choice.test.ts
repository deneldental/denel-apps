/**
 * Task 8.22-B fix round 1 (P2-205) — choosing an X-ray's type: the words and the states, defined once.
 *
 * An X-ray with no type is charged nothing and cannot be priced afterwards (the price comes from the one
 * service linked to its type), so the Add X-ray sheet makes the type required. The words and the states of
 * the types read (not read yet, could not be read, none) are defined once in
 * `features/xrays/utils/xray-type-choice.ts`; this file pins them, and that no screen keeps a copy of its
 * own (a copy is how screens drift apart).
 */
import { describe, expect, it } from 'vitest'
import {
  NO_XRAY_TYPES_MESSAGE,
  XRAY_TYPE_LABEL,
  XRAY_TYPE_PRICE_HINT,
  XRAY_TYPES_UNREAD_MESSAGE,
  xrayTypesState,
} from '@/features/xrays/utils/xray-type-choice'
import { portalSourceFiles, readPortalSource, withoutComments } from './_source-scan'

describe('the words', () => {
  it('are the ones the Add X-ray sheet always had', () => {
    expect(XRAY_TYPE_LABEL).toBe('X-ray type *')
    expect(XRAY_TYPE_PRICE_HINT).toBe('The price comes from the type.')
    expect(NO_XRAY_TYPES_MESSAGE).toBe(
      'No X-ray types yet. Ask an administrator to add them in Settings → Imaging → X-ray Types.'
    )
    expect(XRAY_TYPES_UNREAD_MESSAGE).toBe('Could not load the X-ray types.')
  })

  it('mark the type as required with the same asterisk as Patient and Image', () => {
    expect(XRAY_TYPE_LABEL.endsWith(' *')).toBe(true)
  })
})

describe('xrayTypesState', () => {
  it('is loading while nothing has been read and nothing has failed', () => {
    expect(xrayTypesState({ data: undefined, isError: false })).toBe('loading')
  })

  it('is unread when the read failed and nothing is held: never "no types"', () => {
    expect(xrayTypesState({ data: undefined, isError: true })).toBe('unread')
  })

  it('is empty when the list came back with no type in it', () => {
    expect(xrayTypesState({ data: [], isError: false })).toBe('empty')
  })

  it('is ready when there is a type to choose', () => {
    expect(xrayTypesState({ data: [{ id: 'type-1' }], isError: false })).toBe('ready')
  })

  it('keeps a list that was read before a later read failed: ready, not unread', () => {
    expect(xrayTypesState({ data: [{ id: 'type-1' }], isError: true })).toBe('ready')
  })
})

// A sentence typed into a screen is a copy. Each of these lives in the shared module and nowhere else.
describe('no screen keeps a copy of the words', () => {
  const sources = portalSourceFiles().map((file) => ({
    file,
    code: withoutComments(readPortalSource(file)),
  }))
  const where = (literal: string) =>
    sources.filter((s) => s.code.includes(literal)).map((s) => s.file)

  it.each([
    ['the label', 'X-ray type *'],
    ['the price line', 'The price comes from the type.'],
    ['the no-types sentence', 'No X-ray types yet.'],
    ['the could-not-load sentence', 'Could not load the X-ray types.'],
  ])('%s is written once, in the shared module', (_what, literal) => {
    expect(where(literal)).toEqual(['features/xrays/utils/xray-type-choice.ts'])
  })

  it('the Add X-ray sheet draws the shared field', () => {
    const code = withoutComments(readPortalSource('features/xrays/components/add-xray-sheet.tsx'))
    expect(code).toContain('<XrayTypeField')
    expect(code).toContain("from './xray-type-field'")
  })
})

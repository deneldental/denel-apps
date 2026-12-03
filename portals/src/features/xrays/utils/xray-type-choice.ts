/**
 * Choosing an X-ray's type: the words and the states of the read, defined once.
 *
 * An X-ray with no type is charged nothing (the price comes from the one service linked to its type) and
 * nothing can add the type afterwards, so the Add X-ray sheet makes the type required, in these words, through
 * `XrayTypeField`. A sentence typed into a screen is a copy, and copies drift (`xray-type-choice.test.ts`
 * fails for one).
 */

/** The label of the type box. The asterisk is the same one `Patient *` and `Image *` carry. */
export const XRAY_TYPE_LABEL = 'X-ray type *'

/** Under the box while there is a type to choose. */
export const XRAY_TYPE_PRICE_HINT = 'The price comes from the type.'

/** Said when the list came back with no (active) X-ray type to choose. */
export const NO_XRAY_TYPES_MESSAGE =
  'No X-ray types yet. Ask an administrator to add them in Settings → Imaging → X-ray Types.'

/** Said when the types could not be read: never "no types", which would send the person to an administrator. */
export const XRAY_TYPES_UNREAD_MESSAGE = 'Could not load the X-ray types.'

/**
 * Where the read of the types stands:
 *  - `loading`: not read yet and nothing has failed (nothing is said);
 *  - `unread`: it failed and no list is held (say so, offer another try);
 *  - `empty`: it came back with no type in it (say where to add one);
 *  - `ready`: there is a type to choose. A list read before a later read failed is still `ready`.
 */
export type XrayTypesState = 'loading' | 'unread' | 'empty' | 'ready'

export function xrayTypesState(read: {
  data: readonly unknown[] | undefined
  isError: boolean
}): XrayTypesState {
  if (read.data === undefined) return read.isError ? 'unread' : 'loading'
  return read.data.length === 0 ? 'empty' : 'ready'
}

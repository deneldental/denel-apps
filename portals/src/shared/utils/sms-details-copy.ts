import { bracedList } from '@denel/utils'

/**
 * The words a screen uses when a message holds a detail its sender cannot fill. The idea is called
 * a "detail" everywhere, and what the patient would get is the detail "typed out as it is" — never
 * "in braces" (in a dental clinic they are on teeth), "tags" or "placeholders".
 */

/** "it" for one detail, "them" for several. */
export const itOrThem = (names: readonly string[]): string => (names.length > 1 ? 'them' : 'it')

/** "typed out as it is" / "typed out as they are". */
export const typedOutAsItIs = (names: readonly string[]): string =>
  names.length > 1 ? 'typed out as they are' : 'typed out as it is'

/** "{url} typed out as it is" / "{doctor} and {url} typed out as they are", the names as typed. */
export const seenAsTyped = (names: readonly string[]): string =>
  `${bracedList(names)} ${typedOutAsItIs(names)}`

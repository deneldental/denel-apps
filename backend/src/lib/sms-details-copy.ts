import { bracedList } from '@denel/utils'

/**
 * The words the server uses, in a sentence a screen shows as it is, when a message holds a detail
 * its sender cannot fill (batch B2, phase 2, UX-19). The idea is called a "detail" everywhere, and
 * what the patient would get is the detail "typed out as it is" - never "in braces" (in a dental
 * clinic they are on teeth), a "tag" or a "placeholder".
 *
 * The portal says the same words through its own copy of these three helpers
 * (portals/src/shared/utils/sms-details-copy.ts), so a refusal read in a toast and the notice under
 * the editor agree.
 */

/** "it" for one detail, "them" for several. */
export const itOrThem = (names: readonly string[]): string => (names.length > 1 ? 'them' : 'it')

/** "typed out as it is" / "typed out as they are". */
export const typedOutAsItIs = (names: readonly string[]): string =>
  names.length > 1 ? 'typed out as they are' : 'typed out as it is'

/** "{url} typed out as it is" / "{doctor} and {url} typed out as they are", the names as typed. */
export const seenAsTyped = (names: readonly string[]): string =>
  `${bracedList(names)} ${typedOutAsItIs(names)}`

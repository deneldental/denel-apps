/**
 * "First name" for a greeting in a text — batch B1, 3-17.
 *
 * It used to be the first word of the name, so `Dr. Ama Boateng` was greeted "Hi Dr." and
 * `Nana Kwame Asante` "Hi Nana". Four copies of that rule (the free-form texts, the Bulk fill, the
 * lab texts, the Holidays screen) also disagreed on a blank name: "there", "Valued Patient", or the
 * full name. This is the one rule.
 */

/** What a greeting says when there is no name at all. */
export const FIRST_NAME_FALLBACK = 'Valued Patient'

/** Titles a name may start with, lower-cased and without punctuation. */
const TITLES: ReadonlySet<string> = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'mx',
  'dr',
  'prof',
  'professor',
  'rev',
  'pastor',
  'hon',
  'sir',
  'madam',
  'nana',
])

function isTitle(word: string): boolean {
  return TITLES.has(word.toLowerCase().replace(/[.,]+$/, ''))
}

/**
 * The name to greet a person by: the first word of their name that is not a title (`Mr. John Doe`
 * → `John`, `Dr. Ama Boateng` → `Ama`). A name that is only a title keeps the title (`Dr.`), and a
 * missing or blank name is `FIRST_NAME_FALLBACK`. A word is a title only when it is exactly one —
 * `Drew` and `Missy` are names.
 */
export function firstNameOf(name: string | null | undefined): string {
  const words = (name ?? '').split(/\s+/).filter(Boolean)
  if (words.length === 0) return FIRST_NAME_FALLBACK
  return words.find((word) => !isTitle(word)) ?? words[0]
}

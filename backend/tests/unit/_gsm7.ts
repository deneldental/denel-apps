/**
 * How a text is billed by an SMS provider, for the tests that pin a text's wording to the GSM-7
 * alphabet (batch B2: 3-10, 3-22). Not a test itself.
 *
 * A text written only in the GSM 03.38 alphabet is 160 characters a message, 153 each once it needs
 * more than one. One character outside it — an em dash, a curly quote, a cedi sign, a letter such as
 * Ɛ — turns the WHOLE message into the other kind, 70 characters a message, 67 each once it needs
 * more. A few GSM characters (`{ } [ ] \ ^ ~ | €`) sit behind an escape code and take two places.
 * The portal keeps its own copy of this table for the counter under a text box
 * (portals/src/shared/utils/sms-length.ts).
 */

/** The GSM 03.38 basic alphabet (without its escape code). */
const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
)
/** Characters behind the escape code: each takes two places. */
const GSM_EXTENSION = new Set('\f^{}\\[~]|€')

/** The first character of `text` that is not in the GSM alphabet, or null when there is none. */
export function firstNonGsm7(text: string): string | null {
  for (const character of text) {
    if (!GSM_BASIC.has(character) && !GSM_EXTENSION.has(character)) return character
  }
  return null
}

export function isGsm7(text: string): boolean {
  return firstNonGsm7(text) === null
}

/** How many messages the text is billed as (at least 1). */
export function smsSegments(text: string): number {
  if (!isGsm7(text)) return text.length <= 70 ? 1 : Math.ceil(text.length / 67)
  let places = 0
  for (const character of text) places += GSM_EXTENSION.has(character) ? 2 : 1
  return places <= 160 ? 1 : Math.ceil(places / 153)
}

/**
 * How many text messages (and so how much SMS credit) a message will use.
 *
 * A text in the GSM alphabet holds 160 characters — 153 each once it needs more than one. One
 * character outside that alphabet (an em dash, a curly quote, a letter such as Ɛ, Ɔ or Ŋ) turns the
 * whole message into the other kind, 70 characters — 67 each once it needs more than one. A few GSM
 * characters (`{ } [ ] \ ^ ~ | €`) take the room of two. The figure is "about": a detail such as
 * `{{firstName}}` is replaced by the patient's real name when the text is sent.
 */

/** The GSM 03.38 basic alphabet (without its escape code). */
const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
)
/** Characters the GSM alphabet has behind its escape code: each takes two places. */
const GSM_EXTENSION = new Set('\f^{}\\[~]|€')

export interface SmsLength {
  /** The characters as the text box counts them. */
  characters: number
  /** About how many texts the message is billed as (at least 1). */
  segments: number
  /** True when a character outside the GSM alphabet makes the texts the 70-character kind. */
  unicode: boolean
}

export function smsLength(text: string): SmsLength {
  let places = 0
  let unicode = false
  for (const character of text) {
    if (GSM_BASIC.has(character)) places += 1
    else if (GSM_EXTENSION.has(character)) places += 2
    else {
      unicode = true
      break
    }
  }
  const used = unicode ? text.length : places
  const [single, multi] = unicode ? [70, 67] : [160, 153]
  const segments = used <= single ? 1 : Math.ceil(used / multi)
  return { characters: text.length, segments, unicode }
}

/** "200 / 918 characters · about 2 SMS", with the reason added when the texts are the shorter kind. */
export function smsCounterText(text: string, maxLength: number): string {
  const { characters, segments, unicode } = smsLength(text)
  const base = `${characters} / ${maxLength} characters · about ${segments} SMS`
  return unicode ? `${base} · a special character makes each SMS shorter (70 characters)` : base
}

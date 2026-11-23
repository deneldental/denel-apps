/**
 * The question a screen asks before it sends a text to patients. Real texts are on and cost credit,
 * and a sent text cannot be recalled, so the screen says how many patients get it and what sending
 * does before anything goes out. For `useConfirm().confirm(...)`.
 */

/** "1 patient", "143 patients". */
export const patientCount = (n: number): string => `${n} ${n === 1 ? 'patient' : 'patients'}`

/** Said with the question when patients who asked not to be contacted were left out; empty if none. */
export function optedOutSentence(n: number): string {
  if (n <= 0) return ''
  return n === 1
    ? '1 patient who has asked not to be contacted is left out.'
    : `${n} patients who have asked not to be contacted are left out.`
}

export function sendConfirmation(n: number) {
  const who = patientCount(n)
  return {
    title: `Send this text to ${who}?`,
    description: `${n === 1 ? 'The patient gets' : 'Each patient gets'} it once and it uses SMS credit. A sent text cannot be recalled.`,
    confirmLabel: `Send to ${who}`,
    tone: 'default' as const,
  }
}

/**
 * Said under an audience when patients matched but have nobody to text (no number of their own and
 * no guardian's): the server leaves them out of the audience and counts them, and the screen says
 * so instead of counting them as texts to be sent (final review R3a-02). Empty if none.
 */
export function noPhoneSentence(n: number): string {
  if (n <= 0) return ''
  return n === 1
    ? '1 patient has no phone number and is left out.'
    : `${n} patients have no phone number and are left out.`
}

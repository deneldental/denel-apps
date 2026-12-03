/**
 * The sentence under the title of Refunds & Reversals (Task 8.22-E-4, P2-222).
 *
 * The page offers up to three tabs, and the third (Credit notes & voids) is the administrator's, so a page that
 * says "Three ways ..." above two tabs misleads the receptionist. The sentence is built from the tabs the
 * signed-in role is actually shown: it counts them and names them.
 */

const COUNT_WORD = ['No', 'One', 'Two', 'Three', 'Four', 'Five']

/** "a", "a and b", "a, b and c". */
function listed(names: string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** `tabNames` are the labels of the tabs drawn, in order: "Two ways to give money back or undo a charge: ...". */
export function refundWaysSentence(tabNames: string[]): string {
  const count = COUNT_WORD[tabNames.length] ?? String(tabNames.length)
  const ways = tabNames.length === 1 ? 'way' : 'ways'
  return `${count} ${ways} to give money back or undo a charge: ${listed(tabNames)}. Pick the one that matches the situation.`
}

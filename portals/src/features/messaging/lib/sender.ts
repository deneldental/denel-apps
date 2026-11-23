/**
 * The "From" box on the SMS forms is an optional override. Blank — the default — means "use the
 * clinic's sender name", which the server resolves (the Sender ID on the Hubtel page first). So a
 * blank box, or one holding only spaces, sends NO sender at all: the server treats a missing sender
 * as "use the configured one", and would treat an empty string as a name.
 */
export function senderForSend(from: string): string | undefined {
  return from.trim() || undefined
}

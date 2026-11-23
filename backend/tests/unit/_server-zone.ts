/**
 * Run a check as if the server were in another time zone (batch B1, 3-4: the day and time in a text
 * are the clinic's, whatever zone the server runs in).
 *
 * Node reads `process.env.TZ` again when it is assigned, but NOT when it is deleted, so the zone the
 * server started with is captured here and put back explicitly — a `delete` would leave the test
 * file in the zone it set.
 */
const SERVER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

export async function inServerZone<T>(zone: string, check: () => T | Promise<T>): Promise<T> {
  process.env.TZ = zone
  try {
    return await check()
  } finally {
    process.env.TZ = SERVER_ZONE
  }
}

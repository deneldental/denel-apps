/**
 * Which database a test that COMMITS rows may run against (T1 / 6-11). Not a test itself, and free
 * of imports so a unit test can load it without a database.
 *
 * The old guard looked at the host alone. The owner's local server also holds other projects'
 * databases (`melarc_*`), and a `DATABASE_URL` pointed at one of them would have passed it. A
 * committing test now runs only when the host is this machine AND the database is this project's:
 * `denel`, or a scratch copy such as `denel_check`.
 */

/** Hosts that are this machine (`host.docker.internal` is the container engine's name for it). */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'host.docker.internal'])

/** `denel`, or a name that starts with `denel_`. Never `melarc_*`, never `postgres`, never a look-alike. */
const isOwnDatabase = (name: string) => name === 'denel' || name.startsWith('denel_')

/** True for a URL that names a database on this machine whose name is this project's own. */
export function isLocalDatabaseUrl(url: string | undefined | null): boolean {
  if (!url) return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (!/^postgres(ql)?:$/.test(parsed.protocol)) return false
  if (!LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) return false
  let name: string
  try {
    name = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  } catch {
    return false
  }
  return isOwnDatabase(name.toLowerCase())
}

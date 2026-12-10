/**
 * Which tiles the Integrations hub shows, and what the e-mail tile says.
 *
 * The page defines a tile for every integration the system can talk to, but the clinic uses seven, and
 * a hub of seventeen — most of them "Needs Config" or greyed out — hid the ones that matter. The
 * rest stay defined in the page, with their routes, and come back by adding their id here.
 */

/** The tiles shown, by id. */
export const HUB_TILE_IDS = [
  'hubtel-sms',
  'resend-email',
  'cloudflare-r2',
  'neon-storage',
  'storage-routing',
  'db-backup',
  'cron-engine',
] as const

/** Keeps `all`'s order and drops every tile whose id is not in `HUB_TILE_IDS`. */
export function visibleTiles<T extends { id: string }>(all: readonly T[]): T[] {
  const shown: readonly string[] = HUB_TILE_IDS
  return all.filter((tile) => shown.includes(tile.id))
}

/**
 * What the e-mail tile says, from the server's answer to "do you hold the Resend key?".
 * A call that failed, or an answer that is not a plain yes or no, is "unknown" — never
 * "not_set_up": the page must not claim a setup problem it did not see.
 */
export function emailTileStatus(
  res: { success: boolean; data?: { configured: boolean } } | null
): 'connected' | 'not_set_up' | 'unknown' {
  if (!res?.success) return 'unknown'
  if (res.data?.configured === true) return 'connected'
  if (res.data?.configured === false) return 'not_set_up'
  return 'unknown'
}

// ── The words on the hub (fix batch F2b, UX-24) ────────────────────────────────────────────────

/** Every state a tile can be in. */
export type HubStatus =
  | 'connected'
  | 'disconnected'
  | 'needs_config'
  | 'not_set_up'
  | 'unknown'
  | 'checking'

/**
 * The status words, in one set and one way of writing them: "Connected", "Needs setup", "Off". The
 * hub used to say "Needs Config", "Not set up" and "Not Connected" for what a clinic owner reads as
 * one thing, with mixed capitals. "Couldn't check" stays its own state: the page must not claim a
 * setup problem it did not see.
 */
export const STATUS_LABEL: Record<HubStatus, string> = {
  connected: 'Connected',
  disconnected: 'Off',
  needs_config: 'Needs setup',
  not_set_up: 'Needs setup',
  unknown: "Couldn't check",
  checking: 'Checking…',
}

/**
 * What the e-mail tile says where other tiles have a Configure button. E-mail is set on the server,
 * so the page cannot offer a form; it says what to do and who to ask instead of "Set on the server"
 * and nothing more.
 */
export function emailTileNote(status: HubStatus): string {
  switch (status) {
    case 'connected':
      return 'Set on the server. Nothing to do on this page.'
    case 'not_set_up':
    case 'needs_config':
      return 'Ask your technical contact to add the Resend key.'
    case 'unknown':
      return 'Could not check. If emails are not arriving, ask your technical contact to look at the Resend key.'
    case 'checking':
      return 'Checking…'
    default:
      return 'Set on the server. Nothing to do on this page.'
  }
}

/** The providers' display names ("DigitalOcean Spaces"), not their ids ("do-spaces"). */
export function providerNames(
  ids: readonly string[],
  providers: ReadonlyArray<{ id: string; label: string }>
): string[] {
  return ids.map((id) => providers.find((p) => p.id === id)?.label ?? id)
}

/** The warning when some kind of file is set to be kept in a provider that is not set up. */
export function storageWarning(names: readonly string[]): string {
  const list =
    names.length <= 1
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  const plural = names.length > 1
  return `Some files are set to be kept in ${list}, which ${plural ? 'are' : 'is'} not set up yet. Uploading those files will fail until ${plural ? 'they are' : 'it is'} set up.`
}

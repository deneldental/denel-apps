/**
 * What the bell remembers, as `<visit id>@<its time>` keys (P2-201). The time is part of the key, so a visit that
 * is moved is a new alert for its new time. Two things are kept apart on purpose:
 *
 *  - RAISED: the alert's toast was put on screen in THIS page load. Memory only. The minute poll and every
 *    re-run of the monitor's effect ask `hasAlerted` first, so a visit is raised once per page. It goes with the
 *    page: a reload while the toast was on screen, and nobody had pressed Reviewed, brings the alert back, as it
 *    must (a notice nobody saw is not a notice that was reviewed).
 *  - REVIEWED: the person pressed Reviewed (or the toast was dismissed). Kept in the browser TAB's
 *    `sessionStorage`, read once when the page loads and written when the alert is acknowledged, so a reload in
 *    the same tab does not ring a reviewed alert again. A new tab, and a new sign-in (`clearAlertedAppointments`),
 *    start fresh.
 *
 * A key is only useful while its visit can still be alerted, so writing one drops every key whose visit is more
 * than a day gone (and any entry that is no time at all).
 *
 * Every storage access is in a try/catch (touching `window.sessionStorage` can itself throw): a browser that
 * blocks storage, or a full one, only loses the memory across reloads, and the alerts still ring, once per page.
 */
const STORAGE_KEY = 'denel.reviewedAppointmentAlerts.v1'

const ONE_DAY_MS = 24 * 60 * 60 * 1000

function readReviewedKeys(): string[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === 'string')
      : []
  } catch {
    return []
  }
}

/** Raised in this page load: gone with the page. */
const raised = new Set<string>()

/** Reviewed in this tab: read once, as the page loads. */
const reviewed = new Set<string>(readReviewedKeys())

/** Can the visit this key is for still be alerted? Its time is after the last `@`; a key with none is not ours. */
function isStillUseful(key: string, now: number): boolean {
  const time = Date.parse(key.slice(key.lastIndexOf('@') + 1))
  return Number.isFinite(time) && time > now - ONE_DAY_MS
}

/** Has this alert been raised in this page, or reviewed in this tab? Then it is not raised again. */
export function hasAlerted(key: string): boolean {
  return raised.has(key) || reviewed.has(key)
}

/** The alert's toast is on screen in this page. Not written anywhere: a reload brings it back until it is reviewed. */
export function markRaised(key: string): void {
  raised.add(key)
}

/** The person pressed Reviewed (or the toast was dismissed): remember it for the tab, and drop keys gone stale. */
export function markReviewed(key: string): void {
  reviewed.add(key)
  const now = Date.now()
  for (const known of reviewed) {
    if (!isStillUseful(known, now)) reviewed.delete(known)
  }
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...reviewed]))
  } catch {
    // Storage is full or blocked: the alert was reviewed, and this page load remembers it.
  }
}

/** Forget every alert, raised and reviewed, in memory and in the tab: the next person to sign in on it starts with a bell that has rung for nothing. */
export function clearAlertedAppointments(): void {
  raised.clear()
  reviewed.clear()
  try {
    window.sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing could have been stored.
  }
}

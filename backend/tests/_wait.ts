/**
 * Bounded polling for the work a request leaves behind (T1 / 6-13). Not a test itself, and free of
 * imports so a unit test can load it without a database.
 *
 * Some of the app's work is detached from the request that caused it: the audit row of a sign-in,
 * the text a reset sends, the detached write after an answer. A test that reads straight after the
 * answer races it, and a fixed `setTimeout(300)` is the wrong cure both ways: on a loaded machine
 * 300 ms is not enough (a flake), on a quiet one it is a pause every run pays for. These helpers
 * poll instead: they return as soon as the thing has happened, and give up with a sentence that
 * names what was waited for after `timeoutMs` (5 s unless told otherwise).
 *
 * Waiting for something that DOES happen: `waitFor` / `waitForValue`.
 * Waiting for something that must NOT happen ("no stray row", "no text was sent"): `waitForSettled`
 * reads until the value has stayed the same for `quietMs`, so a late arrival restarts the window
 * instead of slipping past a fixed sleep. Absence can only be shown over a window; the window is
 * explicit, and it is bounded.
 */

export interface WaitOptions {
  /** Give up (throw) after this long. Default 5000. */
  timeoutMs?: number
  /** Pause between two reads. Default 25. */
  intervalMs?: number
  /** What is being waited for, for the sentence a timeout throws. */
  what?: string
}

export interface SettleOptions extends WaitOptions {
  /** The value must stay the same for this long. Default 200. */
  quietMs?: number
}

const DEFAULT_TIMEOUT_MS = 5000
const DEFAULT_INTERVAL_MS = 25
const DEFAULT_QUIET_MS = 200

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Polls `read` until `ready(value)` holds; returns the value that satisfied it. */
export async function waitForValue<T>(
  read: () => T | Promise<T>,
  ready: (value: T) => boolean,
  options: WaitOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const deadline = Date.now() + timeoutMs
  let value = await read()
  while (!ready(value)) {
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${options.what ?? 'the condition'}; last value: ${show(value)}`
      )
    }
    await pause(intervalMs)
    value = await read()
  }
  return value
}

/** Polls `predicate` until it is true. */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  options: WaitOptions = {}
): Promise<void> {
  await waitForValue(predicate, (ok) => ok === true, options)
}

/**
 * Polls `read` until its value has not changed for `quietMs` and returns it: the count has
 * settled. Throws when it is still changing at `timeoutMs`.
 */
export async function waitForSettled<T>(
  read: () => T | Promise<T>,
  options: SettleOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  const quietMs = options.quietMs ?? DEFAULT_QUIET_MS
  const deadline = Date.now() + timeoutMs
  let value = await read()
  let seen = show(value)
  let since = Date.now()
  while (Date.now() - since < quietMs) {
    if (Date.now() >= deadline) {
      throw new Error(
        `timed out after ${timeoutMs} ms waiting for ${options.what ?? 'the value'} to settle; last value: ${seen}`
      )
    }
    await pause(intervalMs)
    value = await read()
    const now = show(value)
    if (now !== seen) {
      seen = now
      since = Date.now()
    }
  }
  return value
}

/** A value as the text a timeout reports and `waitForSettled` compares. */
function show(value: unknown): string {
  try {
    return (
      JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)) ??
      String(value)
    )
  } catch {
    return String(value)
  }
}

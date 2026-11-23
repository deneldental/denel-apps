/**
 * The net under every backend test: a test never reaches a real provider (T1 / 6-4).
 *
 * The owner's local database holds LIVE service settings (Hubtel, R2 and Resend are saved in
 * `clinic_settings`, not read from the environment), so blanking the SMS and Resend variables in
 * `vitest.config.ts` does not stop a test that forgot to mock a sender from calling the real
 * provider. This file makes that structural: `tests/setup-no-network.ts` calls
 * `installNoNetworkGuard()` before every test file, and from then on a request to a real provider
 * host throws a plain error that names the host.
 *
 * Two doors are shut, because the backend uses both:
 *  - `globalThis.fetch` (Hubtel, Resend, Google, QStash and the Redis REST cache),
 *  - `node:https` / `node:http` `request` and `get` (the S3 client behind R2 and DO Spaces,
 *    Cloudinary's SDK, Sentry's transport and web-push all go through these, not through fetch).
 *
 * A test that installs its own `fetch` stub (`vi.stubGlobal`, `vi.spyOn`, or an assignment to
 * `globalThis.fetch`) replaces the wrapper and is untouched. Local addresses (localhost, 127.0.0.1,
 * ::1) and every host that is not a known provider stay allowed: this is a deny-list of the places
 * a text, an e-mail, a file or a calendar entry could really go, not a firewall.
 *
 * Not a test itself; `tests/unit/no-network-guard.test.ts` proves it.
 */
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'

/**
 * A provider host: the name itself, or any sub-domain of it. Written as the registrable name so
 * that `sms.hubtel.com` and a future `api.hubtel.com` are both covered.
 */
export const PROVIDER_DOMAINS = [
  'hubtel.com', // SMS
  'resend.com', // e-mail
  'cloudflarestorage.com', // R2 (<account>.r2.cloudflarestorage.com)
  'digitaloceanspaces.com', // DO Spaces
  'googleapis.com', // Calendar, People, OAuth token + revoke, FCM
  'google.com', // OAuth consent / userinfo
  'cloudinary.com', // images
  'sentry.io', // error reports
  'upstash.io', // QStash and the Redis REST cache
  'mozilla.com', // web-push (updates.push.services.mozilla.com)
  'apple.com', // web-push (web.push.apple.com)
  'windows.com', // web-push (*.notify.windows.com)
] as const

const MARK = Symbol.for('denel.no-network-guard')

/** The provider domain `host` belongs to, or null when it is not a provider (or is local). */
export function providerDomainOf(host: string): string | null {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (!name) return null
  if (name === 'localhost' || name === '::1' || /^127\.\d+\.\d+\.\d+$/.test(name)) return null
  for (const domain of PROVIDER_DOMAINS) {
    if (name === domain || name.endsWith(`.${domain}`)) return domain
  }
  return null
}

function refusal(host: string): Error {
  return new Error(`A test tried to reach ${host}; stub fetch in the test`)
}

/** The host a `fetch` argument points at; null for a relative address or one that cannot be read. */
function hostOfFetchInput(input: unknown): string | null {
  try {
    if (input instanceof URL) return input.hostname
    if (typeof Request !== 'undefined' && input instanceof Request)
      return new URL(input.url).hostname
    return new URL(String(input)).hostname
  } catch {
    return null
  }
}

/** Wraps `fetch`: a provider host answers a rejected promise, anything else goes to `original`. */
export function guardFetch(original: typeof fetch): typeof fetch {
  const guarded = (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => {
    const host = hostOfFetchInput(input)
    if (host && providerDomainOf(host)) throw refusal(host)
    return original(input, init)
  }) as typeof fetch
  ;(guarded as unknown as Record<symbol, boolean>)[MARK] = true
  return guarded
}

type RequestFn = typeof https.request

/** The host a `request(...)` call points at: a URL or string first argument, else the options. */
function hostOfRequestArgs(args: unknown[]): string | null {
  const first = args[0]
  try {
    if (first instanceof URL) return first.hostname
    if (typeof first === 'string') return new URL(first).hostname
  } catch {
    return null
  }
  const options = [first, args[1]].find(
    (o): o is { hostname?: string; host?: string } => typeof o === 'object' && o !== null
  )
  return options?.hostname ?? options?.host ?? null
}

/** Wraps `http(s).request` / `get`: a provider host throws at once, anything else goes through. */
export function guardRequest<T extends RequestFn | typeof http.request>(original: T): T {
  const guarded = function (this: unknown, ...args: unknown[]) {
    const host = hostOfRequestArgs(args)
    if (host && providerDomainOf(host)) throw refusal(host)
    return (original as (...a: unknown[]) => unknown).apply(this, args)
  } as unknown as T
  ;(guarded as unknown as Record<symbol, boolean>)[MARK] = true
  return guarded
}

/** True for a function this file made: how a test (and `install`) tells the guard from a stub. */
export function isNoNetworkGuard(fn: unknown): boolean {
  return typeof fn === 'function' && (fn as unknown as Record<symbol, boolean>)[MARK] === true
}

/** Idempotent: a second call (another test file in the same process) wraps nothing twice. */
export function installNoNetworkGuard(): void {
  if (!isNoNetworkGuard(globalThis.fetch)) globalThis.fetch = guardFetch(globalThis.fetch)
  for (const mod of [https, http] as const) {
    if (!isNoNetworkGuard(mod.request))
      mod.request = guardRequest(mod.request) as typeof mod.request
    if (!isNoNetworkGuard(mod.get)) mod.get = guardRequest(mod.get) as typeof mod.get
  }
  // `import { request } from 'node:https'` reads the named export, which is a copy until synced.
  syncBuiltinESMExports()
}

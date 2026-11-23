/**
 * No backend test reaches a real provider (T1 / 6-4).
 *
 * `tests/setup-no-network.ts` (vitest.config.ts `setupFiles`) wraps `fetch` and node's http(s)
 * `request` / `get` before every test file. This file proves, in order: the wiring is in place
 * (the globals this very file sees ARE the guard, which fails first if the `setupFiles` line goes,
 * so no assertion below can make a real call), the guard refuses every provider host with a plain
 * error that names the host, a test's own `fetch` stub replaces it, and local addresses stay open.
 */
import http from 'node:http'
import https from 'node:https'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  guardFetch,
  guardRequest,
  installNoNetworkGuard,
  isNoNetworkGuard,
  PROVIDER_DOMAINS,
  providerDomainOf,
} from '../_no-network'

/** One real-looking address per provider the backend talks to (the hosts named by 6-4 first). */
const PROVIDER_URLS = [
  'https://sms.hubtel.com/v1/messages/send',
  'https://api.resend.com/emails',
  'https://abc123.r2.cloudflarestorage.com/bucket/key',
  'https://oauth2.googleapis.com/token',
  'https://www.googleapis.com/calendar/v3/calendars',
  'https://people.googleapis.com/v1/people/me/connections',
  'https://api.cloudinary.com/v1_1/demo/image/upload',
  'https://o123.ingest.sentry.io/api/1/envelope/',
  'https://qstash.upstash.io/v2/schedules',
  'https://eu1-example-123.upstash.io/ping',
  'https://region.digitaloceanspaces.com/bucket/key',
  'https://updates.push.services.mozilla.com/wpush/v2/abc',
] as const

const hostOf = (url: string) => new URL(url).hostname

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the wiring: vitest.config.ts runs the guard before every test file', () => {
  it('fetch, https.request/get and http.request/get are the guard (this fails first if setupFiles goes)', () => {
    expect(isNoNetworkGuard(globalThis.fetch)).toBe(true)
    expect(isNoNetworkGuard(https.request)).toBe(true)
    expect(isNoNetworkGuard(https.get)).toBe(true)
    expect(isNoNetworkGuard(http.request)).toBe(true)
    expect(isNoNetworkGuard(http.get)).toBe(true)
  })

  it('installing twice wraps nothing twice', () => {
    const before = globalThis.fetch
    installNoNetworkGuard()
    expect(globalThis.fetch).toBe(before)
  })
})

describe('the installed fetch refuses every provider host', () => {
  it.each(PROVIDER_URLS)('%s', async (url) => {
    // Never make the call unless the guard is what answers it.
    expect(isNoNetworkGuard(globalThis.fetch)).toBe(true)

    await expect(fetch(url, { method: 'POST', body: '{}' })).rejects.toThrow(
      `A test tried to reach ${hostOf(url)}; stub fetch in the test`
    )
    // A plain Error, not a network error and not a subclass a caller might special-case.
    await expect(fetch(new URL(url))).rejects.toMatchObject({ name: 'Error' })
    await expect(fetch(new Request(url))).rejects.toThrow(/A test tried to reach/)
  })

  it("answers with a rejected promise, never a synchronous throw (a caller's .catch still runs)", async () => {
    expect(isNoNetworkGuard(globalThis.fetch)).toBe(true)

    let promise: Promise<Response> | undefined
    expect(() => {
      promise = fetch('https://sms.hubtel.com/x')
    }).not.toThrow()
    await expect(promise).rejects.toThrow(/sms\.hubtel\.com/)
  })
})

describe('the installed http(s) request and get refuse every provider host', () => {
  it.each(PROVIDER_URLS)('%s', (url) => {
    expect(isNoNetworkGuard(https.request)).toBe(true)
    const message = `A test tried to reach ${hostOf(url)}; stub fetch in the test`
    const options = { hostname: hostOf(url), method: 'PUT' }

    expect(() => https.request(url)).toThrow(message)
    expect(() => https.request(new URL(url))).toThrow(message)
    expect(() => https.request(options)).toThrow(message)
    expect(() => https.request(url, { method: 'PUT' })).toThrow(message)
    expect(() => https.get(url)).toThrow(message)
    expect(() => http.request(url.replace('https:', 'http:'))).toThrow(message)
    expect(() => http.get({ host: hostOf(url) })).toThrow(message)
  })
})

describe('what stays open', () => {
  it('a test that stubs fetch itself replaces the wrapper and is untouched', async () => {
    const stub = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
    vi.stubGlobal('fetch', stub)

    const res = await fetch('https://sms.hubtel.com/v1/messages/send', { method: 'POST' })

    expect(stub).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(200)
  })

  it('a stub installed with vi.spyOn replaces the wrapper too', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 202 }))

    const res = await fetch('https://api.resend.com/emails')

    expect(spy).toHaveBeenCalledTimes(1)
    expect(res.status).toBe(202)
    spy.mockRestore()
    expect(isNoNetworkGuard(globalThis.fetch)).toBe(true)
  })

  it('after unstubAllGlobals the guard is back (the stub never leaks into the next test)', async () => {
    vi.stubGlobal('fetch', vi.fn())
    vi.unstubAllGlobals()

    expect(isNoNetworkGuard(globalThis.fetch)).toBe(true)
    await expect(fetch('https://sms.hubtel.com/x')).rejects.toThrow(/sms\.hubtel\.com/)
  })

  it('local addresses and hosts that are not providers go through to the real fetch', async () => {
    const original = vi.fn(async () => new Response('local'))
    const guarded = guardFetch(original as unknown as typeof fetch)

    for (const url of [
      'http://localhost:3000/api/health',
      'http://127.0.0.1:5434/x',
      'http://[::1]:3000/x',
      'https://example.com/x',
      'https://api.deneldental.com/api/health',
      '/relative/path',
    ]) {
      await guarded(url)
    }

    expect(original).toHaveBeenCalledTimes(6)
  })

  it('local addresses go through the request guard to the real request', () => {
    const original = vi.fn(() => 'the request')
    const guarded = guardRequest(original as unknown as typeof https.request)

    expect(guarded('http://localhost:3000/x')).toBe('the request')
    expect(guarded({ hostname: '127.0.0.1', port: 5434 })).toBe('the request')
    expect(guarded({ host: 'example.com' })).toBe('the request')
    expect(original).toHaveBeenCalledTimes(3)
  })
})

describe('which hosts are providers', () => {
  it('names the provider domain of a host and of its sub-domains, and only theirs', () => {
    expect(providerDomainOf('sms.hubtel.com')).toBe('hubtel.com')
    expect(providerDomainOf('SMS.Hubtel.com.')).toBe('hubtel.com')
    expect(providerDomainOf('a.b.googleapis.com')).toBe('googleapis.com')
    expect(providerDomainOf('hubtel.com')).toBe('hubtel.com')
    // A look-alike is not a sub-domain.
    expect(providerDomainOf('nothubtel.com')).toBeNull()
    expect(providerDomainOf('hubtel.com.example.org')).toBeNull()
    expect(providerDomainOf('localhost')).toBeNull()
    expect(providerDomainOf('127.0.0.1')).toBeNull()
    expect(providerDomainOf('::1')).toBeNull()
    expect(providerDomainOf('')).toBeNull()
  })

  it('every host 6-4 names is covered', () => {
    for (const host of [
      'sms.hubtel.com',
      'api.resend.com',
      'acct.r2.cloudflarestorage.com',
      'www.googleapis.com',
      'api.cloudinary.com',
      'o1.ingest.sentry.io',
      'api.upstash.io',
      'qstash.upstash.io',
    ]) {
      expect(providerDomainOf(host), host).not.toBeNull()
    }
    expect(PROVIDER_DOMAINS.length).toBeGreaterThanOrEqual(8)
  })
})

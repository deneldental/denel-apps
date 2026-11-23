/**
 * What a signed-in person may write into their OWN `name` and `image` through Better Auth's
 * `POST /api/auth/update-user` (audit sec-13). The allowlist hook in auth.ts keeps every other key
 * out; this module judges the two values that are let in.
 *
 * Without it a Receptionist could rename themselves "Administrator" (the audit-log view joins the
 * live `user.name`, so every past and future actor label changes with it) and store a ~1 MB
 * `image` string that every Access listing then returns. No screen calls the endpoint today, so
 * the rules can be strict:
 *
 *   name   a string of 1 to 200 characters, no space at either end, no control or invisible
 *          character (the ones that make one name read as another: bidi overrides, zero-width
 *          space, line separators)
 *   image  empty or null (clears the picture), a `private-file://` reference this server issued
 *          (its tag verifies), or an address under one of the clinic's own storage origins — in
 *          2 KB or less
 *
 * Every refusal is a plain sentence for the 400 the hook answers. Heavy dependencies (the storage
 * SDKs, the private-file signer) are loaded only when an image has to be judged, so this module
 * costs nothing to import into auth.ts.
 */

/** Longest name a person may give themselves, in characters as a person counts them. */
export const MAX_SELF_NAME_LENGTH = 200
/** Longest picture reference: a real storage address or private reference is far shorter. */
export const MAX_SELF_IMAGE_LENGTH = 2048

/** Every private reference starts with this (the same marker as lib/private-files.ts). */
const PRIVATE_REF_PREFIX = 'private-file://'

/**
 * Control characters (including the C1 set), the line and paragraph separators, and the invisible
 * or direction-changing format characters that let one name pass for another. Joiners (U+200C,
 * U+200D) are left alone: scripts and emoji sequences need them.
 */
const CONTROL_OR_INVISIBLE =
  /[\p{Cc}\u2028\u2029\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/u
/** Whitespace or a control character anywhere in an address. */
const BLANK_OR_CONTROL = /[\s\p{Cc}]/u

const NAME_NOT_TEXT = 'Your name must be text.'
const NAME_EMPTY = 'Your name cannot be empty.'
const NAME_EDGE_SPACE = 'Your name cannot start or end with a space.'
const NAME_TOO_LONG = `Your name can be at most ${MAX_SELF_NAME_LENGTH} characters.`
const NAME_INVISIBLE = 'Your name cannot contain control or invisible characters.'
const IMAGE_NOT_TEXT = 'Your picture must be a link to a file stored by the clinic.'
const IMAGE_TOO_LONG = 'That picture link is too long.'
const IMAGE_NOT_OURS = 'That picture is not one this system stored.'

/** The sentence to refuse `name` with, or null when it may be stored. */
export function selfNameProblem(name: unknown): string | null {
  if (typeof name !== 'string') return NAME_NOT_TEXT
  if (CONTROL_OR_INVISIBLE.test(name)) return NAME_INVISIBLE
  const trimmed = name.trim()
  if (trimmed.length === 0) return NAME_EMPTY
  if (trimmed !== name) return NAME_EDGE_SPACE
  if (Array.from(name).length > MAX_SELF_NAME_LENGTH) return NAME_TOO_LONG
  return null
}

/**
 * The public addresses the clinic's uploads are served from: each configured storage's public URL
 * (R2, Spaces), or for Spaces its own address when it has no public URL, and Cloudinary's.
 * R2 without a public URL has none — its S3 endpoint answers signed requests only. A storage whose
 * settings cannot be read has no address here; the others still count.
 */
export async function publicStorageBases(): Promise<string[]> {
  const { listProviders } = await import('./storage-providers')
  const bases: string[] = []
  for (const adapter of listProviders()) {
    try {
      if (adapter.kind === 'cloudinary') {
        const cfg = await adapter.loadConfig()
        if (cfg?.cloudName) bases.push(`https://res.cloudinary.com/${cfg.cloudName}`)
        continue
      }
      const cfg = await adapter.loadConfig()
      if (!cfg) continue
      const publicUrl = cfg.publicUrl?.trim().replace(/\/+$/, '')
      if (publicUrl) {
        bases.push(publicUrl)
      } else if (adapter.endpointIsPubliclyReadable && cfg.endpoint && cfg.bucket) {
        bases.push(`${adapter.normalizeEndpoint(cfg.endpoint, cfg.bucket)}/${cfg.bucket}`)
      }
    } catch {
      // This storage's settings cannot be read: it has no public address to offer.
    }
  }
  return bases
}

export interface ImageCheckDeps {
  /** Is this a reference this server issued (its tag verifies)? */
  isPrivateRef: (value: string) => boolean | Promise<boolean>
  /** The public addresses the clinic's uploads are served from. */
  publicBases: () => Promise<readonly string[]>
}

async function defaultIsPrivateRef(value: string): Promise<boolean> {
  try {
    const { parsePrivateRef } = await import('./private-files')
    return parsePrivateRef(value) !== null
  } catch {
    // PRIVATE_FILE_REF_SECRET is not set: nothing can be verified, so nothing is accepted.
    return false
  }
}

/** The sentence to refuse `image` with, or null when it may be stored (null and '' clear it). */
export async function selfImageProblem(
  image: unknown,
  deps: Partial<ImageCheckDeps> = {}
): Promise<string | null> {
  if (image === null || image === '') return null
  if (typeof image !== 'string') return IMAGE_NOT_TEXT
  // Before any lookup: a 900,000-character value must cost nothing to refuse.
  if (image.length > MAX_SELF_IMAGE_LENGTH) return IMAGE_TOO_LONG
  if (BLANK_OR_CONTROL.test(image)) return IMAGE_NOT_OURS

  if (image.startsWith(PRIVATE_REF_PREFIX)) {
    const isPrivateRef = deps.isPrivateRef ?? defaultIsPrivateRef
    return (await isPrivateRef(image)) ? null : IMAGE_NOT_OURS
  }

  const bases = await (deps.publicBases ?? publicStorageBases)()
  // `base + '/'`: an address that only STARTS like one of ours (…r2.dev.evil.example) is not ours.
  return bases.some((base) => image.startsWith(`${base}/`)) ? null : IMAGE_NOT_OURS
}

/**
 * The first thing wrong with the values of an `update-user` body, as a sentence, or null. Only the
 * fields that are in the request are judged.
 */
export async function selfProfileProblem(
  body: unknown,
  deps: Partial<ImageCheckDeps> = {}
): Promise<string | null> {
  if (typeof body !== 'object' || body === null) return null
  if (Object.hasOwn(body, 'name')) {
    const problem = selfNameProblem((body as Record<string, unknown>).name)
    if (problem) return problem
  }
  if (Object.hasOwn(body, 'image')) {
    const problem = await selfImageProblem((body as Record<string, unknown>).image, deps)
    if (problem) return problem
  }
  return null
}

/**
 * What a signed-in person may write into their own `name` and `image` (Better Auth's
 * `POST /api/auth/update-user`), audit sec-13.
 *
 * The allowlist hook in auth.ts checked KEYS only: a Receptionist could rename themselves
 * "Administrator" (the audit-log view joins the live `user.name`, so every past and future actor
 * label changes with it) and store a ~1 MB `image` string that every Access listing then returns.
 * The VALUES are checked now (lib/self-profile.ts): a name of 1 to 200 characters with no control
 * or invisible characters and no space at either end, and a picture that is empty (to clear it),
 * a `private-file://` reference this server issued, or an address under one of the clinic's own
 * storage origins, in 2 KB or less.
 *
 * Two layers are tested: the pure checks, and the hook (`authBeforeHook`) that applies them.
 * The real-database version of the allowlist is tests/integration/auth-update-user.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  providers: [] as Array<Record<string, unknown>>,
  loadCalls: 0,
}))

vi.mock('../../src/lib/private-files', () => ({
  // A reference whose tag verifies ends in this one; anything else was not issued by this server.
  parsePrivateRef: (value: string) =>
    value.startsWith('private-file://r2/') && value.endsWith('#0123456789abcdef')
      ? { provider: 'r2', key: 'staff/1/avatar/1.jpg' }
      : null,
}))
vi.mock('../../src/lib/storage-providers', () => ({ listProviders: () => state.providers }))

import { authBeforeHook } from '../../src/auth'
import {
  MAX_SELF_IMAGE_LENGTH,
  MAX_SELF_NAME_LENGTH,
  publicStorageBases,
  selfImageProblem,
  selfNameProblem,
  selfProfileProblem,
} from '../../src/lib/self-profile'

const R2_PUBLIC = 'https://pub-abc123.r2.dev'
const VALID_REF = 'private-file://r2/staff/1/avatar/1.jpg#0123456789abcdef'

function r2(config: Record<string, unknown> | null | Error) {
  return {
    id: 'r2',
    kind: 's3-compat',
    endpointIsPubliclyReadable: false,
    normalizeEndpoint: (endpoint: string) => endpoint,
    loadConfig: async () => {
      state.loadCalls++
      if (config instanceof Error) throw config
      return config
    },
  }
}
const doSpaces = (config: Record<string, unknown> | null) => ({
  id: 'do_spaces',
  kind: 's3-compat',
  endpointIsPubliclyReadable: true,
  normalizeEndpoint: (endpoint: string) => endpoint,
  loadConfig: async () => config,
})
const cloudinary = (config: Record<string, unknown> | null) => ({
  id: 'cloudinary',
  kind: 'cloudinary',
  loadConfig: async () => config,
})

beforeEach(() => {
  state.loadCalls = 0
  state.providers = [
    r2({
      endpoint: 'https://acct.r2.cloudflarestorage.com',
      bucket: 'denel-public',
      publicUrl: `${R2_PUBLIC}/`,
    }),
    doSpaces(null),
    cloudinary({ cloudName: 'denel-clinic' }),
  ]
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('selfNameProblem', () => {
  it('lets an ordinary name through, whatever script it is written in', () => {
    for (const name of [
      'Ama Owusu',
      "Kofi O'Neil-Smith Jr.",
      'Yaa Asantewaa',
      'Nana Ɛdwoa Ɔkyere',
      '李小龍',
      'A',
    ]) {
      expect(selfNameProblem(name), name).toBeNull()
    }
  })

  it('refuses what is not text', () => {
    for (const name of [123, null, undefined, {}, ['Ama'], true]) {
      expect(selfNameProblem(name), String(name)).toBe('Your name must be text.')
    }
  })

  it('refuses a name with nothing in it', () => {
    for (const name of ['', ' ', '   ', '\t']) {
      expect(selfNameProblem(name), JSON.stringify(name)).not.toBeNull()
    }
  })

  it('refuses a space at either end: a trimmed name only', () => {
    expect(selfNameProblem(' Ama')).toBe('Your name cannot start or end with a space.')
    expect(selfNameProblem('Ama ')).toBe('Your name cannot start or end with a space.')
    expect(selfNameProblem('Ama\u00a0')).toBe('Your name cannot start or end with a space.')
  })

  it('holds the length to 1..200 characters, counted as a person counts them', () => {
    expect(MAX_SELF_NAME_LENGTH).toBe(200)
    expect(selfNameProblem('a'.repeat(200))).toBeNull()
    expect(selfNameProblem('a'.repeat(201))).toBe('Your name can be at most 200 characters.')
    // 200 characters that take two UTF-16 units each are still 200 characters.
    expect(selfNameProblem('😀'.repeat(200))).toBeNull()
    expect(selfNameProblem('😀'.repeat(201))).toBe('Your name can be at most 200 characters.')
  })

  it('refuses control and invisible characters, which can make one name read as another', () => {
    for (const name of [
      'Ama\nOwusu',
      'Ama\u0000Owusu',
      'Ama\u0007',
      'Ama\u007fOwusu',
      'Ama\u0085Owusu',
      'Ama\u2028Owusu',
      'Ama\u200bOwusu',
      'Ama\u202eusuwO',
      'Ama\u2066Owusu',
      'Ama\ufeffOwusu',
    ]) {
      expect(selfNameProblem(name), JSON.stringify(name)).toBe(
        'Your name cannot contain control or invisible characters.'
      )
    }
  })
})

describe('selfImageProblem', () => {
  it('lets a person clear their picture', async () => {
    expect(await selfImageProblem(null)).toBeNull()
    expect(await selfImageProblem('')).toBeNull()
  })

  it('accepts a private reference this server issued', async () => {
    expect(await selfImageProblem(VALID_REF)).toBeNull()
  })

  it('refuses a private reference this server did not issue (a planted or altered tag)', async () => {
    const forged = 'private-file://r2/staff/1/avatar/1.jpg#ffffffffffffffff'
    expect(await selfImageProblem(forged)).toBe('That picture is not one this system stored.')
    expect(await selfImageProblem('private-file://')).not.toBeNull()
  })

  it("accepts an address under one of the clinic's own storage origins", async () => {
    for (const url of [
      `${R2_PUBLIC}/staff/1/avatar/1.jpg`,
      'https://res.cloudinary.com/denel-clinic/image/upload/v1/avatars/1.jpg',
    ]) {
      expect(await selfImageProblem(url), url).toBeNull()
    }
  })

  it('refuses any other address, however much it looks like one of ours', async () => {
    for (const url of [
      'https://evil.example/avatar.png',
      `${R2_PUBLIC}.evil.example/avatar.png`,
      `https://evil.example/${R2_PUBLIC}/avatar.png`,
      `https://pub-abc123.r2.dev@evil.example/avatar.png`,
      `http://pub-abc123.r2.dev/avatar.png`,
      `${R2_PUBLIC}`,
      'https://res.cloudinary.com/someone-else/image/upload/v1/x.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,iVBORw0KGgo=',
      'not a url at all',
    ]) {
      expect(await selfImageProblem(url), url).toBe('That picture is not one this system stored.')
    }
  })

  it('refuses what is not text', async () => {
    for (const image of [123, true, {}, ['x'], undefined]) {
      expect(await selfImageProblem(image), String(image)).toBe(
        'Your picture must be a link to a file stored by the clinic.'
      )
    }
  })

  it('holds the link to 2 KB, and refuses a longer one before looking anything up', async () => {
    expect(MAX_SELF_IMAGE_LENGTH).toBe(2048)
    const prefix = `${R2_PUBLIC}/`
    const longest = prefix + 'a'.repeat(MAX_SELF_IMAGE_LENGTH - prefix.length)
    expect(longest).toHaveLength(2048)
    expect(await selfImageProblem(longest)).toBeNull()

    state.loadCalls = 0
    expect(await selfImageProblem(`${longest}a`)).toBe('That picture link is too long.')
    expect(await selfImageProblem(`data:image/png;base64,${'A'.repeat(900_000)}`)).toBe(
      'That picture link is too long.'
    )
    expect(state.loadCalls).toBe(0)
  })

  it('accepts nothing but a private reference when no storage has a public address', async () => {
    state.providers = [r2(null), doSpaces(null), cloudinary(null)]

    expect(await selfImageProblem(`${R2_PUBLIC}/avatar.jpg`)).not.toBeNull()
    expect(await selfImageProblem(VALID_REF)).toBeNull()
  })

  it('does not fail on a storage that cannot be read: the others still count', async () => {
    state.providers = [
      r2(new Error('integrations unreadable')),
      cloudinary({ cloudName: 'denel-clinic' }),
    ]

    expect(
      await selfImageProblem('https://res.cloudinary.com/denel-clinic/image/upload/v1/a.jpg')
    ).toBeNull()
    expect(await selfImageProblem(`${R2_PUBLIC}/avatar.jpg`)).not.toBeNull()
  })
})

describe('publicStorageBases', () => {
  it('lists the public address of each configured storage, without a trailing slash', async () => {
    state.providers = [
      r2({
        endpoint: 'https://acct.r2.cloudflarestorage.com',
        bucket: 'b',
        publicUrl: `${R2_PUBLIC}//`,
      }),
      doSpaces({ endpoint: 'https://fra1.digitaloceanspaces.com', bucket: 'denel', publicUrl: '' }),
      cloudinary({ cloudName: 'denel-clinic' }),
    ]

    expect(await publicStorageBases()).toEqual([
      R2_PUBLIC,
      'https://fra1.digitaloceanspaces.com/denel',
      'https://res.cloudinary.com/denel-clinic',
    ])
  })

  it('leaves out R2 when it has no public address: its S3 endpoint answers signed requests only', async () => {
    state.providers = [
      r2({ endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'b', publicUrl: '' }),
    ]

    expect(await publicStorageBases()).toEqual([])
  })
})

describe('selfProfileProblem', () => {
  it('checks only the fields that are in the request', async () => {
    expect(await selfProfileProblem({ name: 'Ama Owusu' })).toBeNull()
    expect(await selfProfileProblem({ image: null })).toBeNull()
    expect(await selfProfileProblem({})).toBeNull()
  })

  it('names the first thing wrong', async () => {
    expect(await selfProfileProblem({ name: '', image: 'https://evil.example/x.png' })).toBe(
      'Your name cannot be empty.'
    )
    expect(await selfProfileProblem({ name: 'Ama', image: 'https://evil.example/x.png' })).toBe(
      'That picture is not one this system stored.'
    )
  })
})

describe('the update-user hook (authBeforeHook)', () => {
  const runHook = (body: Record<string, unknown>, path = '/update-user') =>
    authBeforeHook({ path, body } as never).then(
      () => null,
      (err: { name?: string; statusCode?: number; message?: string }) => err
    )

  it('control: an ordinary rename and clearing the picture go through', async () => {
    expect(await runHook({ name: 'Ama Owusu' })).toBeNull()
    expect(await runHook({ image: null })).toBeNull()
    expect(await runHook({ name: 'Ama Owusu', image: VALID_REF })).toBeNull()
  })

  it('refuses a name that is not a name, with a plain 400 sentence', async () => {
    for (const name of ['', '   ', ' Ama', 'x'.repeat(201), 'Ama\u202eOwusu', 'Ama\nOwusu', 123]) {
      const refusal = await runHook({ name })
      expect(refusal?.name, JSON.stringify(name)).toBe('APIError')
      expect(refusal?.statusCode, JSON.stringify(name)).toBe(400)
      expect(refusal?.message, JSON.stringify(name)).toMatch(/^Your name /)
    }
  })

  it('refuses a picture that is not one the clinic stored, and a 900,000-character one', async () => {
    for (const image of [
      'https://evil.example/x.png',
      'javascript:alert(1)',
      `data:image/png;base64,${'A'.repeat(900_000)}`,
      { url: 'x' },
    ]) {
      const refusal = await runHook({ image })
      expect(refusal?.statusCode, String(image).slice(0, 40)).toBe(400)
      expect(refusal?.message, String(image).slice(0, 40)).toMatch(/picture/)
    }
  })

  it('still refuses a forbidden key first, with its own sentence', async () => {
    const refusal = await runHook({ name: 'Ama', roleId: 'admin' })
    expect(refusal?.statusCode).toBe(400)
    expect(refusal?.message).toBe('Only name and image can be changed on your own profile.')
  })

  it('looks at no other endpoint: a sign-in with a name field is not an update-user', async () => {
    expect(await runHook({ name: '', image: 'x'.repeat(5000) }, '/sign-in/email')).toBeNull()
  })
})

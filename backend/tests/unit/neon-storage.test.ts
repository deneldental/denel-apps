/**
 * Neon Object Storage as a backup target: its settings, a path-style S3 client
 * (Neon's endpoint needs `forcePathStyle`), the backup upload and a connection
 * test. The AWS SDK is faked so the arguments it is given can be read.
 */
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  clients: [] as Array<Record<string, unknown>>,
  sent: [] as Array<{ name: string; input: Record<string, unknown> }>,
  sendError: null as Error | null,
}))

vi.mock('@aws-sdk/client-s3', () => {
  class S3Client {
    constructor(config: Record<string, unknown>) {
      sdk.clients.push(config)
    }
    async send(command: { constructor: { name: string }; input: Record<string, unknown> }) {
      sdk.sent.push({ name: command.constructor.name, input: command.input })
      if (sdk.sendError) throw sdk.sendError
      return {}
    }
  }
  class PutObjectCommand {
    constructor(public input: Record<string, unknown>) {}
  }
  class ListObjectsV2Command {
    constructor(public input: Record<string, unknown>) {}
  }
  return { S3Client, PutObjectCommand, ListObjectsV2Command }
})
vi.mock('../../src/lib/integrations', () => ({ getNeonStorageConfig: vi.fn() }))

import { getNeonStorageConfig } from '../../src/lib/integrations'
import {
  makeNeonClient,
  normalizeNeonConfig,
  testNeonStorage,
  uploadBackupToNeon,
} from '../../src/lib/neon-storage'

const CONFIG = {
  endpoint: 'https://s3.example.neon.tech',
  bucket: 'db-backups',
  region: 'eu-central-1',
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'secretEXAMPLE',
}

beforeEach(() => {
  sdk.clients.length = 0
  sdk.sent.length = 0
  sdk.sendError = null
  vi.mocked(getNeonStorageConfig).mockReset()
  vi.mocked(getNeonStorageConfig).mockResolvedValue({ ...CONFIG })
})

describe('normalizeNeonConfig', () => {
  it('trims every text field and drops a trailing slash from the endpoint', () => {
    expect(
      normalizeNeonConfig({
        endpoint: ' https://x.example/ ',
        bucket: ' db-backups ',
        region: ' eu-central-1 ',
        accessKeyId: ' a ',
        secretAccessKey: ' b ',
      })
    ).toEqual({
      endpoint: 'https://x.example',
      bucket: 'db-backups',
      region: 'eu-central-1',
      accessKeyId: 'a',
      secretAccessKey: 'b',
    })
  })
})

describe('makeNeonClient', () => {
  it('addresses the bucket by path, signs for the saved region and asks for no optional checksums', () => {
    makeNeonClient({ ...CONFIG, endpoint: 'https://s3.example.neon.tech/' })
    expect(sdk.clients).toHaveLength(1)
    expect(sdk.clients[0]).toMatchObject({
      forcePathStyle: true,
      endpoint: 'https://s3.example.neon.tech',
      region: 'eu-central-1',
      credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secretEXAMPLE' },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    })
  })
})

describe('uploadBackupToNeon', () => {
  it('puts the object in the saved bucket, with no ACL', async () => {
    const body = Readable.from(['dump'])
    await uploadBackupToNeon('SYS/backups/daily-6pm/x.sql.gz', body, 'application/gzip')
    expect(sdk.sent).toHaveLength(1)
    expect(sdk.sent[0].name).toBe('PutObjectCommand')
    expect(sdk.sent[0].input).toEqual({
      Bucket: 'db-backups',
      Key: 'SYS/backups/daily-6pm/x.sql.gz',
      Body: body,
      ContentType: 'application/gzip',
    })
    expect(sdk.sent[0].input).not.toHaveProperty('ACL')
  })

  it('says it is not configured when nothing is saved', async () => {
    vi.mocked(getNeonStorageConfig).mockResolvedValue(null)
    await expect(uploadBackupToNeon('k', Buffer.from('x'), 'application/gzip')).rejects.toThrow(
      'Neon Object Storage is not configured'
    )
    expect(sdk.sent).toHaveLength(0)
  })

  it.each([
    'endpoint',
    'bucket',
    'region',
    'accessKeyId',
    'secretAccessKey',
  ] as const)('says it is not configured when %s is blank or only spaces', async (field) => {
    vi.mocked(getNeonStorageConfig).mockResolvedValue({ ...CONFIG, [field]: '   ' })
    await expect(uploadBackupToNeon('k', Buffer.from('x'), 'application/gzip')).rejects.toThrow(
      'Neon Object Storage is not configured'
    )
    expect(sdk.sent).toHaveLength(0)
  })
})

describe('testNeonStorage', () => {
  it('lists one object of the saved bucket and reports it reachable', async () => {
    const result = await testNeonStorage()
    expect(result).toEqual({ ok: true, bucket: 'db-backups' })
    expect(sdk.sent[0].name).toBe('ListObjectsV2Command')
    expect(sdk.sent[0].input).toEqual({ Bucket: 'db-backups', MaxKeys: 1 })
  })

  it('returns the message, and does not throw, when the call is refused', async () => {
    sdk.sendError = new Error('AccessDenied')
    expect(await testNeonStorage()).toEqual({ ok: false, error: 'AccessDenied' })
  })

  it('returns the not-configured sentence, and does not throw, when nothing is saved', async () => {
    vi.mocked(getNeonStorageConfig).mockResolvedValue(null)
    expect(await testNeonStorage()).toEqual({
      ok: false,
      error: 'Neon Object Storage is not configured',
    })
  })
})

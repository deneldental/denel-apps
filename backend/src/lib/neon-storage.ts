// Neon Object Storage as a DATABASE-BACKUP target.
//
// Kept apart from `storage-providers.ts` on purpose: that registry feeds file
// routing and the signed `private-file://` references (which only know R2 and
// DO Spaces). Neon's S3 endpoint is beta, needs path-style addressing, and holds
// nothing but the nightly dump — so it has its own small module, and
// `backup-scheduler.ts` chooses between the two upload paths.

import type { Readable } from 'node:stream'
import { ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getNeonStorageConfig, type NeonStorageConfig } from './integrations'

export const NEON_NOT_CONFIGURED = 'Neon Object Storage is not configured'

/** Trim every text field and drop a trailing slash from the endpoint. */
export function normalizeNeonConfig(cfg: NeonStorageConfig): NeonStorageConfig {
  return {
    endpoint: cfg.endpoint.trim().replace(/\/+$/, ''),
    bucket: cfg.bucket.trim(),
    region: cfg.region.trim(),
    accessKeyId: cfg.accessKeyId.trim(),
    secretAccessKey: cfg.secretAccessKey.trim(),
  }
}

/**
 * Path-style addressing (`<endpoint>/<bucket>/<key>`) is what Neon's S3 endpoint
 * expects. Optional checksums stay off, as for the other providers.
 */
export function makeNeonClient(cfg: NeonStorageConfig): S3Client {
  const c = normalizeNeonConfig(cfg)
  return new S3Client({
    region: c.region,
    endpoint: c.endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })
}

async function loadConfigured(): Promise<NeonStorageConfig> {
  const saved = await getNeonStorageConfig()
  if (!saved) throw new Error(NEON_NOT_CONFIGURED)
  const cfg = normalizeNeonConfig({
    endpoint: saved.endpoint ?? '',
    bucket: saved.bucket ?? '',
    region: saved.region ?? '',
    accessKeyId: saved.accessKeyId ?? '',
    secretAccessKey: saved.secretAccessKey ?? '',
  })
  if (!cfg.endpoint || !cfg.bucket || !cfg.region || !cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error(NEON_NOT_CONFIGURED)
  }
  return cfg
}

/** Save one backup object in the saved bucket. The bucket is private; there is no per-object ACL. */
export async function uploadBackupToNeon(
  key: string,
  body: Readable | Buffer | Uint8Array,
  contentType: string
): Promise<void> {
  const cfg = await loadConfigured()
  await makeNeonClient(cfg).send(
    new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: contentType })
  )
}

/** A list call (not HeadBucket): a least-privilege key can list but not run bucket-level calls. */
export async function testNeonStorage(): Promise<
  { ok: true; bucket: string } | { ok: false; error: string }
> {
  try {
    const cfg = await loadConfigured()
    await makeNeonClient(cfg).send(new ListObjectsV2Command({ Bucket: cfg.bucket, MaxKeys: 1 }))
    return { ok: true, bucket: cfg.bucket }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

# Neon Object Storage as a database-backup target (design, 2026-12-10)

Status: approved 2026-12-10; **implemented** (code and tests green, not committed); **live check pending** (needs the deployed backend: owner types the bucket keys in the portal, see the plan's Task 5 Step 4).

Build note: Neon has its own module `backend/src/lib/neon-storage.ts` and is NOT in `STORAGE_PROVIDERS` / `PrivateProvider` / the private-file reference pattern (those feed signed `private-file://` links), so the R2 and DO Spaces code is untouched.

## Intent

Production moves to Neon Postgres 18 (project "Denel Apps", AWS Frankfurt), with the backend on Dokploy
(Hetzner, Helsinki). The owner wants the daily database dump (`backup-daily`: `pg_dump -> gzip -> object
storage`) to land in **Neon Object Storage**, bucket `db-backups` (private), in the same project.

## What exists

`backend/src/lib/backup-scheduler.ts` uploads through `uploadPrivateToProvider(cfg.targetProvider, ...)`.
Providers live in `lib/storage-providers.ts` (R2, DigitalOcean Spaces, Cloudinary); the Backup card in
Settings -> Integrations picks `targetProvider` (`'r2' | 'do_spaces'`, `lib/integrations.ts`, `routes/integrations.ts`).
Provider settings (endpoint, bucket, region, keys) are typed into the portal and stored in the database
(`integration_*` keys), not in environment variables. Neon is not a provider, and `makeS3Client` does not set
path-style addressing, which Neon's S3 endpoint needs (SigV4, `forcePathStyle`).

## Goals

- Add a Neon Object Storage provider that the **Backup card** can select, so the nightly dump and a
  manual "back up now" write to `db-backups`.
- The owner enters the endpoint, region and keys in the portal (as for R2); no secret goes through chat,
  the repository or CI.
- Prove it end to end: a real dump lands in the bucket and can be downloaded and restored.

## Non-goals / anti-goals

- File uploads (patient files, branding) stay on R2: Neon is **not** offered in the storage-routing table.
- No presigned downloads, no public URLs, no Neon API/CLI integration, no bucket management from the app.
- **Nothing of R2 is removed or changed (owner, 2026-12-10).** The R2 provider, its configuration card and
  its use as a backup target stay exactly as they are, as does DO Spaces. Neon is an additional option in
  the Backup card's target list, so the owner can switch back to R2 (or use it as a second copy) at any time.

## Constraints

- Neon Object Storage is **beta** (Frankfurt and Ohio only); the bucket lives inside the same Neon project,
  so deleting the project deletes the backups. The owner keeps the occasional manual download as the
  independent copy; Neon point-in-time restore is the second layer.
- Free plan for now: the restore window is short, so the daily dump matters more.

## Approaches considered

1. **New backup-only provider `neon_storage` (chosen).** Own config type and portal card, path-style client,
   selectable only as the Backup target. Small, isolated, no effect on file routing.
2. Add Neon as a full provider in `StorageProviderId` (routing, public URLs, usage panel). More code, more
   places to test, and it invites sending patient files to a beta store. Rejected.
3. Reuse the R2 provider with a custom endpoint. Hacky: R2 wants a public and a private bucket, and its
   client has no path-style. Rejected.

## Design (the builder decides the details)

- Config `NeonStorageConfig { endpoint, bucket, region, accessKeyId, secretAccessKey }`, KV key
  `integration_neon_storage`, getter and setter beside the R2 ones; secrets masked on read like the others.
- `targetProvider` gains `'neon_storage'`; `uploadPrivateToProvider` / `getPrivateTarget` handle it with
  `forcePathStyle: true`, the bucket itself as the private target (no per-object ACL), and the same
  checksum settings as the other clients unless Neon's docs say otherwise.
- Portal: a Neon Object Storage card on the Integrations page (reusing the S3-compatible card) and the new
  option in the Backup card's target list; wording uses "Neon Object Storage".
- Tests: provider unit tests (path-style, no ACL header, not-configured error), route test for saving the
  config and choosing the target, the existing backup tests still green. A live check against the real bucket
  is done by the owner entering the keys after the first deploy.

## Left to the builder / open

- The exact endpoint and region values Neon gives for a branch's S3 endpoint (read from Neon's docs and the
  bucket's connection panel when building; tested live).
- Whether Neon needs a different checksum setting than R2 (found by the live test).

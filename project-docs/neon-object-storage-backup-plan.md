# Neon Object Storage Backup Target Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the nightly database dump (and a manual run) be saved to Neon Object Storage, chosen as a third "Storage target" on the Backup card, with R2 and DigitalOcean Spaces untouched.

**Architecture:** A new, self-contained backend module `lib/neon-storage.ts` owns the Neon config, a path-style S3 client and the backup upload. `backup-scheduler.ts` calls it when `targetProvider === 'neon_storage'` and otherwise follows the existing `uploadPrivateToProvider` path unchanged. Neon is deliberately NOT added to `STORAGE_PROVIDERS`, `StorageProviderId`, `PrivateProvider` or the private-file reference pattern: those feed signed `private-file://` links and file routing, which Neon must not join (design non-goal). The portal gets a Neon card (the shared S3 card with a `backupOnly` switch), a route, a hub tile and a Backup-card option.

**Tech Stack:** Hono routes, `@aws-sdk/client-s3`, Drizzle KV (`clinic_settings`, encrypted by `lib/integrations.ts`), Vitest, React + TanStack Query in `portals/`.

**Spec:** `project-docs/neon-object-storage-backup-design.md`

## Global Constraints

- **Nothing of R2 or DO Spaces is removed or changed** (owner, 2026-12-10): their providers, cards, routes, defaults (`targetProvider` default stays `'r2'`) and tests stay as they are; new props and options are additive with defaults that keep today's behaviour.
- File uploads stay on R2; Neon is not offered in storage routing, has no public URL, no presigned links, no usage probe.
- Provider id string is `neon_storage`; KV key `integration_neon_storage`; display name "Neon Object Storage"; route prefix `/api/integrations/neon-storage`; portal page `/integrations/neon-storage`.
- Secrets are typed in the portal by the owner, stored encrypted by `writeKv`, never returned (masked with `maskTail`, round-tripped with `SECRET_SENTINEL` / `mergeSecrets`), never logged, never in env vars or CI.
- Neon's endpoint needs path-style addressing and SigV4 (`forcePathStyle: true`); the exact endpoint and region values come from the bucket's connection panel in the Neon console and are checked by the live test (Task 4), not guessed in code.
- Words a person reads follow the repo rules: no "PWA", say "details" not "placeholders" in message copy.
- Tests: run only the named test files (the owner does not want the full suite run unless asked). `pnpm typecheck:tests` is a hard CI gate: run it at the end.

## Review Focus

- **Selected but not configured:** `targetProvider: 'neon_storage'` with no saved keys must fail the backup with a readable sentence ("Neon Object Storage is not configured"), record `failed: ...` on the Backup card, and never throw out of `runBackupNow`. (Task 1, Task 2)
- **Secrets never leak:** `GET /neon-storage` returns only masked tails and booleans; a `PUT` that sends the sentinel keeps the stored keys. (Task 3)
- **Messy endpoint input:** a trailing slash or surrounding spaces in endpoint, bucket or region must not produce a broken request; an endpoint that is not an `https://` URL, or an empty bucket/region, is a 400 on save. (Task 3)
- **R2 regression:** with `targetProvider: 'r2'` the upload still goes to `uploadPrivateToProvider` and never to Neon. (Task 2)
- **Unknown target:** `PUT /backup` with a `targetProvider` that is not one of the three is a 400 and saves nothing. (Task 2)
- **Large dump (known limit, not built):** the upload is a single PUT of the gzipped file (S3 limit 5 GB); fine for a clinic database, multipart is out of scope.

---

### Task 1: Neon config and backup upload module

**Files:**
- Create: `backend/src/lib/neon-storage.ts`
- Modify: `backend/src/lib/integrations.ts` (KV key, type, getter, setter; `BackupConfig.targetProvider` union)
- Test: `backend/tests/unit/neon-storage.test.ts`

**Interfaces:**
- Produces in `integrations.ts`: `INTEGRATION_KEYS.NEON_STORAGE = 'integration_neon_storage'`; `type NeonStorageConfig = { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }`; `getNeonStorageConfig(): Promise<NeonStorageConfig | null>`; `setNeonStorageConfig(v: NeonStorageConfig, by: string): Promise<void>`; `BackupConfig.targetProvider: 'r2' | 'do_spaces' | 'neon_storage'` (do NOT touch `StorageProviderId`).
- Produces in `neon-storage.ts`: `normalizeNeonConfig(cfg: NeonStorageConfig): NeonStorageConfig` (trims all four text fields and strips trailing `/` from the endpoint); `makeNeonClient(cfg: NeonStorageConfig): S3Client`; `uploadBackupToNeon(key: string, body: Readable | Buffer | Uint8Array, contentType: string): Promise<void>`; `testNeonStorage(): Promise<{ ok: true; bucket: string } | { ok: false; error: string }>`.

- [ ] **Step 1: Write the failing tests** in `neon-storage.test.ts`. Mock `@aws-sdk/client-s3` so `S3Client` records its constructor arguments and `send`, and mock `../../src/lib/integrations` (`getNeonStorageConfig`). Tests: (a) `makeNeonClient` passes `forcePathStyle: true`, the trimmed endpoint, the region, the credentials and `requestChecksumCalculation: 'WHEN_REQUIRED'` / `responseChecksumValidation: 'WHEN_REQUIRED'`; (b) `uploadBackupToNeon('SYS/backups/x.sql.gz', body, 'application/gzip')` sends one `PutObjectCommand` with `Bucket` = the configured bucket, `Key`, `ContentType`, and NO `ACL` property; (c) it rejects with `Neon Object Storage is not configured` when the config is null, and also when any of endpoint/bucket/region/accessKeyId/secretAccessKey is blank or only spaces (table test); (d) `normalizeNeonConfig` turns `' https://x.example/ '` into `'https://x.example'`; (e) `testNeonStorage` sends a `ListObjectsV2Command` with `MaxKeys: 1` and returns `{ ok: true, bucket }`, and returns `{ ok: false, error }` (the message, no throw) when `send` rejects or the config is missing.

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter backend exec vitest run tests/unit/neon-storage.test.ts`
Expected: FAIL (module `neon-storage` does not exist).

- [ ] **Step 3: Implement** the type, key, getter and setter in `integrations.ts` (beside the R2 ones, same `readKv` / `writeKv` helpers) and `neon-storage.ts` with the signatures above. One private helper loads the config, normalizes it and throws the "not configured" error; the three exported functions use it. Widen only `BackupConfig.targetProvider`.

- [ ] **Step 4: Run to verify it passes** (same command). Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/lib/neon-storage.ts backend/src/lib/integrations.ts backend/tests/unit/neon-storage.test.ts
git commit -m "feat(backup): Neon Object Storage config and upload module"
```

### Task 2: Backup run chooses the target; save validates it

**Files:**
- Modify: `backend/src/lib/backup-scheduler.ts:52` (dispatch)
- Modify: `backend/src/routes/integrations.ts` (`PUT /backup`, around line 393)
- Test: `backend/tests/unit/backup-run.test.ts` (add cases), `backend/tests/routes/integrations-backup-target.test.ts` (create; copy the mocking header of `integrations-storage.test.ts`)

**Interfaces:**
- Consumes: `uploadBackupToNeon` (Task 1), `BackupConfig.targetProvider` including `'neon_storage'`.
- Produces: `BACKUP_TARGETS = ['r2', 'do_spaces', 'neon_storage'] as const` exported from `lib/integrations.ts`, used by the route to validate.

- [ ] **Step 1: Write the failing tests.** In `backup-run.test.ts` add `vi.mock('../../src/lib/neon-storage', () => ({ uploadBackupToNeon: vi.fn() }))` and cases: with `targetProvider: 'neon_storage'` a successful run calls `uploadBackupToNeon` once with the object key, the read stream and `'application/gzip'`, does NOT call `uploadPrivateToProvider`, and records `lastStatus: 'ok'`; when `uploadBackupToNeon` rejects with `Neon Object Storage is not configured`, the run returns `{ status: 'failed' }`, records `lastStatus` starting `failed: Neon Object Storage is not configured`, and the temp file is removed; with `targetProvider: 'r2'` it still calls `uploadPrivateToProvider` and never `uploadBackupToNeon` (the existing r2 cases stay). In the new route test: `PUT /backup` with `targetProvider: 'neon_storage'` answers 200 and `setBackupConfig` receives it; `targetProvider: 'bogus'` answers 400 and nothing is saved; a body with no `targetProvider` keeps the existing default `'r2'`.

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter backend exec vitest run tests/unit/backup-run.test.ts tests/routes/integrations-backup-target.test.ts`
Expected: the new cases FAIL.

- [ ] **Step 3: Implement.** In `backup-scheduler.ts` replace the single upload line with a branch on `cfg.targetProvider === 'neon_storage'` (call `uploadBackupToNeon(key, upload, 'application/gzip')`, else the existing `uploadPrivateToProvider` call unchanged); keep the explanatory comment. In `PUT /backup`, after the merge, return `c.json({ error: 'Unknown storage target.' }, 400)` when a supplied `targetProvider` is not in `BACKUP_TARGETS`, before any default or save; the existing default to `'r2'` stays.

- [ ] **Step 4: Run to verify it passes** (same command). Expected: PASS, including the old r2 cases.

- [ ] **Step 5: Commit**

```bash
git add backend/src/lib/backup-scheduler.ts backend/src/lib/integrations.ts backend/src/routes/integrations.ts backend/tests/unit/backup-run.test.ts backend/tests/routes/integrations-backup-target.test.ts
git commit -m "feat(backup): run to Neon Object Storage when it is the chosen target"
```

### Task 3: Neon Object Storage routes

**Files:**
- Modify: `backend/src/routes/integrations.ts` (add three routes after the DigitalOcean Spaces block, before `/:provider/usage`)
- Test: `backend/tests/routes/integrations-neon-storage.test.ts` (create; same mocking header as `integrations-storage.test.ts`, mock `../../src/lib/neon-storage` for the test route)

**Interfaces:**
- Consumes: `getNeonStorageConfig`, `setNeonStorageConfig`, `normalizeNeonConfig`, `testNeonStorage`, the file's existing `mergeSecrets`, `maskTail`, `verifySession`, `checkPermission(MODULE, READ|UPDATE)`.
- Produces: `GET /api/integrations/neon-storage` -> `{ success: true, data: { endpoint, bucket, region, hasAccessKey, hasSecretKey, accessKeyMasked, secretKeyMasked } }`; `PUT /neon-storage` body `{ endpoint, bucket, region, accessKeyId, secretAccessKey }` -> `{ success: true }` or 400 `{ error }`; `POST /neon-storage/test` -> `{ success: true, data: { ok, error?, buckets?: [{ role: 'private', bucket, ok, error? }] } }` (the same `StorageTestResult` shape the portal card already renders).

- [ ] **Step 1: Write the failing tests:** GET with a saved config returns masked tails and booleans and the response body (stringified) contains neither full key; GET with no config returns empty strings and false flags; PUT stores the normalized config (trim, no trailing slash) via `setNeonStorageConfig(…, 'u-admin')`; PUT sending `SECRET_SENTINEL` for both keys keeps the stored keys (`setNeonStorageConfig` receives the old values); PUT answers 400 with a sentence for each of: endpoint not starting `https://`, blank bucket, blank region, and writes nothing; POST test returns `ok: true` with one private bucket entry when `testNeonStorage` resolves ok, and `ok: false` with the message when it does not.

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter backend exec vitest run tests/routes/integrations-neon-storage.test.ts`
Expected: FAIL (404 / not found).

- [ ] **Step 3: Implement** the three routes next to the R2 ones, following the R2 handlers' structure (`mergeSecrets<NeonStorageConfig>(body, existing, ['accessKeyId', 'secretAccessKey'])`, then validate, then save). No usage route, no public URL.

- [ ] **Step 4: Run to verify it passes** (same command) and the existing `integrations-storage.test.ts` still passes. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/integrations.ts backend/tests/routes/integrations-neon-storage.test.ts
git commit -m "feat(backup): Neon Object Storage settings routes"
```

### Task 4: Portal card, page, hub tile and Backup option

**Files:**
- Modify: `portals/src/lib/actions/integrations.ts` (types, `getNeonStorageStatus`, `saveNeonStorage`, `testNeonStorage`; widen the two `targetProvider` unions at lines ~159 and ~170)
- Modify: `portals/src/features/integrations/components/s3-compatible-config-card.tsx` (additive `backupOnly?: boolean`, default false)
- Create: `portals/src/features/integrations/components/neon-storage-config-card.tsx`, `portals/src/features/integrations/pages/neon-storage.tsx`
- Modify: `portals/src/app/modules/integrations.tsx` (route `/integrations/neon-storage`), `portals/src/features/integrations/components/backup-config-card.tsx` (option + union), `portals/src/features/integrations/pages/index.tsx` and `portals/src/features/integrations/lib/hub-tiles.ts` (tile `neon-storage`, added to `HUB_TILE_IDS` after `cloudflare-r2`, provider name "Neon Object Storage" in `providerNames`)
- Test: `portals/tests/unit/neon-storage-card.test.tsx` (create), update `portals/tests/unit/integrations-hub-tiles.test.ts` and `integrations-hub.test.tsx` for the extra tile

**Interfaces:**
- Consumes: the three routes of Task 3.
- Produces: `S3CompatibleConfigCard` prop `backupOnly` (when true: hides the Public URL and Plan quota fields and the `StorageUsagePanel`, labels the bucket "Bucket", sends `publicUrl: ''` and `quotaGB: null`); `NeonStorageConfigCard` (no props); Backup card `SelectItem value="neon_storage"` labelled "Neon Object Storage".

- [ ] **Step 1: Write the failing tests.** Card test: rendering `NeonStorageConfigCard` (mock the three actions) shows labels Endpoint URL, Bucket, Region, Access key ID, Secret access key and does NOT show "Public URL prefix", "Plan quota (GB)" or call the usage endpoint; Save sends `{ endpoint, bucket, region, accessKeyId, secretAccessKey }` to `saveNeonStorage`; the secret fields show the sentinel and "Saved: ••••" when keys exist. Regression: rendering the R2 and DO Spaces cards still shows Public URL and Plan quota (backupOnly defaults off). Backup card test (add to an existing backup-card test if one exists, else here): the Storage target list offers Cloudflare R2, DigitalOcean Spaces and Neon Object Storage, and choosing the third saves `targetProvider: 'neon_storage'`. Hub tests: `HUB_TILE_IDS` now includes `neon-storage` right after `cloudflare-r2`, and `visibleTiles` keeps page order.

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter portal exec vitest run tests/unit/neon-storage-card.test.tsx tests/unit/integrations-hub-tiles.test.ts tests/unit/integrations-hub.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement** the actions (same `api.get/put/post` style as the DO Spaces ones), the `backupOnly` prop, the card/page/route, the Backup option and the hub tile (status loader: connected when both keys and a bucket are saved, else needs-config; description "Where the nightly database backup can be saved, in the clinic's Neon project."). Update the two hub tests' expected lists.

- [ ] **Step 4: Run to verify it passes** (same command). Expected: PASS. Also run `pnpm --filter portal exec vitest run tests/unit/integrations-wording.test.tsx tests/unit/screen-text-guards.test.ts` (wording and text guards cover this folder).

- [ ] **Step 5: Commit**

```bash
git add portals/src portals/tests
git commit -m "feat(portal): Neon Object Storage card and Backup target option"
```

### Task 5: Verification gates, docs, and the live check

**Files:**
- Modify: `CLAUDE.md` (one line under Secrets management / Backups noting Neon Object Storage as a backup target and that its keys are typed in Settings → Integrations), `project-docs/secrets-and-integrations.md` (a short "Neon Object Storage (backup target)" entry: what to obtain from the bucket's connection panel, where it goes, never in Doppler)

- [ ] **Step 1: Typecheck and lint what changed**

Run: `pnpm --filter backend typecheck`, `pnpm --filter portal typecheck`, `pnpm typecheck:tests`, `pnpm exec biome check backend/src backend/tests portals/src portals/tests` limited to the changed files.
Expected: 0 errors, no new warnings.

- [ ] **Step 2: Re-run every test file named in Tasks 1 to 4 together.** Expected: all pass.

- [ ] **Step 3: Update the two docs** as described above; mark the design doc's status "implemented, live check pending".

- [ ] **Step 4: Live check (owner types the secrets; after the first deploy).** In the running portal: Settings → Integrations → Neon Object Storage: enter the endpoint, region, keys of the `db-backups` bucket from the Neon console; press Test connection (expect "✓ Private bucket db-backups"); on the Backup card paste the Neon DIRECT (non-pooled) Postgres URL, choose Storage target "Neon Object Storage", enable, save; run the `backup-daily` job once from the Cron Engine card; expect Backup card "Last run … ok" and a `SYS/backups/…sql.gz` object in the bucket (Neon console). Download it, `gunzip` it, and restore it into a scratch Neon branch or local Postgres 18 to prove it is usable. Record the result (and Neon's real endpoint/region/checksum findings) in the design doc.

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md project-docs
git commit -m "docs: Neon Object Storage backup target"
```

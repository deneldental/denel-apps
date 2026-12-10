import { getNeonStorageStatus, saveNeonStorage, testNeonStorage } from '@/lib/actions/integrations'
import { S3CompatibleConfigCard } from './s3-compatible-config-card'

/** Neon Object Storage holds the database backups only: no public URL, quota or usage. */
export function NeonStorageConfigCard() {
  return (
    <S3CompatibleConfigCard
      providerId="neon-storage"
      backupOnly
      label="Neon Object Storage"
      description="Where the nightly database backup can be saved, in the clinic's Neon project. Copy the endpoint, region and keys from the bucket's connection details in the Neon console."
      endpointPlaceholder="https://…"
      regionPlaceholder="eu-central-1"
      statusLoader={getNeonStorageStatus}
      saver={saveNeonStorage}
      tester={testNeonStorage}
    />
  )
}

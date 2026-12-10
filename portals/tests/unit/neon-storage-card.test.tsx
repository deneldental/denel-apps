/**
 * Integrations → Neon Object Storage (a database-backup target): the card asks only for what the
 * backup needs (no public URL, no quota, no usage probe), keeps saved keys as a masked tail, and the
 * Backup card offers it as a third Storage target. R2 and DigitalOcean Spaces keep their full card.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const actions = vi.hoisted(() => ({
  getNeonStorageStatus: vi.fn(),
  saveNeonStorage: vi.fn(),
  testNeonStorage: vi.fn(),
  getProviderUsage: vi.fn(),
  getBackupStatus: vi.fn(),
  saveBackup: vi.fn(),
}))

vi.mock('@/lib/actions/integrations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/actions/integrations')>()),
  ...actions,
}))

// A native <select> stands in for the Radix one, which needs a real pointer to open.
vi.mock('@/shared/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string
    onValueChange: (v: string) => void
    children: ReactNode
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}))

import { BackupConfigCard } from '@/features/integrations/components/backup-config-card'
import { NeonStorageConfigCard } from '@/features/integrations/components/neon-storage-config-card'
import { S3CompatibleConfigCard } from '@/features/integrations/components/s3-compatible-config-card'
import { SECRET_SENTINEL } from '@/lib/actions/integrations'
import { renderWithRouter } from './_test-utils'

const EMPTY = {
  endpoint: '',
  bucket: '',
  region: '',
  hasAccessKey: false,
  hasSecretKey: false,
  accessKeyMasked: null,
  secretKeyMasked: null,
}

/** The card fills its fields from the saved status once it arrives: type only after that. */
async function loadedField(label: string) {
  const field = await screen.findByLabelText(label)
  await waitFor(() => expect(field).not.toBeDisabled())
  return field
}

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset()
  actions.getNeonStorageStatus.mockResolvedValue({ success: true, data: EMPTY })
  actions.saveNeonStorage.mockResolvedValue({ success: true })
  actions.testNeonStorage.mockResolvedValue({ success: true, data: { ok: true } })
  actions.getBackupStatus.mockResolvedValue({
    success: true,
    data: {
      schedule: 'daily-6pm',
      targetProvider: 'r2',
      enabled: true,
      lastRunAt: null,
      lastStatus: null,
      hasConnectionString: true,
      connectionStringMasked: '••••abcd',
    },
  })
  actions.saveBackup.mockResolvedValue({ success: true })
})

describe('Neon Object Storage card', () => {
  it('asks only for endpoint, bucket, region and the two keys, and never probes usage', async () => {
    renderWithRouter(<NeonStorageConfigCard />)
    await screen.findByLabelText('Endpoint URL')

    for (const label of [
      'Endpoint URL',
      'Bucket',
      'Region',
      'Access key ID',
      'Secret access key',
    ]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument()
    }
    expect(screen.queryByText('Public URL prefix')).not.toBeInTheDocument()
    expect(screen.queryByText('Public bucket URL')).not.toBeInTheDocument()
    expect(screen.queryByText('Plan quota (GB)')).not.toBeInTheDocument()
    expect(actions.getProviderUsage).not.toHaveBeenCalled()
  })

  it('saves exactly the five fields that were typed', async () => {
    renderWithRouter(<NeonStorageConfigCard />)
    const endpoint = await loadedField('Endpoint URL')
    fireEvent.change(endpoint, { target: { value: 'https://s3.example.neon.tech' } })
    fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: 'db-backups' } })
    fireEvent.change(screen.getByLabelText('Region'), { target: { value: 'eu-central-1' } })
    fireEvent.change(screen.getByLabelText('Access key ID'), { target: { value: 'AKID' } })
    fireEvent.change(screen.getByLabelText('Secret access key'), { target: { value: 'SECRET' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(actions.saveNeonStorage).toHaveBeenCalledTimes(1))
    expect(actions.saveNeonStorage.mock.calls[0][0]).toEqual({
      endpoint: 'https://s3.example.neon.tech',
      bucket: 'db-backups',
      region: 'eu-central-1',
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
    })
  })

  it('shows saved keys as a masked tail and sends the sentinel back unchanged', async () => {
    actions.getNeonStorageStatus.mockResolvedValue({
      success: true,
      data: {
        endpoint: 'https://s3.example.neon.tech',
        bucket: 'db-backups',
        region: 'eu-central-1',
        hasAccessKey: true,
        hasSecretKey: true,
        accessKeyMasked: '••••1234',
        secretKeyMasked: '••••5678',
      },
    })
    renderWithRouter(<NeonStorageConfigCard />)

    expect(await screen.findByText('Saved: ••••1234')).toBeInTheDocument()
    expect(screen.getByText('Saved: ••••5678')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(actions.saveNeonStorage).toHaveBeenCalledTimes(1))
    expect(actions.saveNeonStorage.mock.calls[0][0]).toMatchObject({
      accessKeyId: SECRET_SENTINEL,
      secretAccessKey: SECRET_SENTINEL,
    })
  })

  it('reports the connection test result', async () => {
    actions.testNeonStorage.mockResolvedValue({
      success: true,
      data: { ok: true, buckets: [{ role: 'private', bucket: 'db-backups', ok: true }] },
    })
    renderWithRouter(<NeonStorageConfigCard />)
    await loadedField('Endpoint URL')

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    expect(await screen.findByText('✓ Private bucket db-backups')).toBeInTheDocument()
  })
})

describe('the shared S3 card keeps its full form for R2 and DigitalOcean Spaces', () => {
  it('still shows the public URL and quota fields, and the usage panel, by default', async () => {
    actions.getProviderUsage.mockResolvedValue({ success: true, data: { usedBytes: 0 } })
    renderWithRouter(
      <S3CompatibleConfigCard
        providerId="do-spaces"
        usageProviderId="do_spaces"
        label="DigitalOcean Spaces"
        description="x"
        statusLoader={async () => ({
          success: true,
          data: {
            endpoint: 'https://nyc3.digitaloceanspaces.com',
            bucket: 'b',
            region: 'nyc3',
            publicUrl: '',
            quotaGB: null,
            hasAccessKey: true,
            hasSecretKey: true,
            accessKeyMasked: '••••1',
            secretKeyMasked: '••••2',
          },
        })}
        saver={async () => ({ success: true })}
        tester={async () => ({ success: true, data: { ok: true } })}
      />
    )

    expect(await screen.findByText('Public URL prefix')).toBeInTheDocument()
    expect(screen.getByText('Plan quota (GB)')).toBeInTheDocument()
    await waitFor(() => expect(actions.getProviderUsage).toHaveBeenCalledWith('do_spaces'))
  })
})

describe('Backup card — Storage target', () => {
  it('offers Cloudflare R2, DigitalOcean Spaces and Neon Object Storage', async () => {
    renderWithRouter(<BackupConfigCard />)
    await screen.findByText('Database Backup')

    const options = screen
      .getAllByRole('option')
      .map((o) => [o.getAttribute('value'), o.textContent])
    expect(options).toEqual(
      expect.arrayContaining([
        ['r2', 'Cloudflare R2'],
        ['do_spaces', 'DigitalOcean Spaces'],
        ['neon_storage', 'Neon Object Storage'],
      ])
    )
  })

  it('saves the Neon target when it is chosen', async () => {
    renderWithRouter(<BackupConfigCard />)
    await screen.findByDisplayValue(SECRET_SENTINEL) // the saved settings have arrived
    const targetSelect = screen
      .getAllByRole('combobox')
      .find((el) => within(el).queryByRole('option', { name: 'Neon Object Storage' }))
    if (!targetSelect) throw new Error('Storage target list not found')

    fireEvent.change(targetSelect, { target: { value: 'neon_storage' } })
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))

    await waitFor(() => expect(actions.saveBackup).toHaveBeenCalledTimes(1))
    expect(actions.saveBackup.mock.calls[0][0]).toMatchObject({ targetProvider: 'neon_storage' })
  })
})

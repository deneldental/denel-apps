import type { ColumnDef } from '@tanstack/react-table'
import { format } from 'date-fns'
import { Download, Eye, Trash2, Upload } from 'lucide-react'
import {
  consentFormUploaded,
  consentStatusBadgeClass,
  consentStatusLabel,
  signedWithoutScan,
} from '@/features/ortho-consent/consent-form-uploaded'
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/components/ui/avatar'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'

export type OrthoConsent = {
  id: string
  patientId: string | null
  name: string
  phone: string | null
  email: string | null
  profileImage: string | null
  consentFormId: string | null
  consentFormUrl: string | null
  status: string
  uploadedAt: Date | null
  notes: string | null
  createdAt: Date
}

function getInitials(name: string) {
  return name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)
}

export const columns: ColumnDef<OrthoConsent>[] = [
  {
    accessorKey: 'patientId',
    header: 'Patient ID',
    cell: ({ row }) => {
      return <div className="font-mono text-sm">{row.original.patientId || 'N/A'}</div>
    },
  },
  {
    accessorKey: 'name',
    header: 'Patient Name',
    cell: ({ row }) => {
      return (
        <div className="flex items-center gap-3 cursor-pointer hover:underline">
          <Avatar className="h-8 w-8">
            <AvatarImage src={row.original.profileImage || undefined} />
            <AvatarFallback>{getInitials(row.original.name)}</AvatarFallback>
          </Avatar>
          <div>
            <div className="font-medium">{row.original.name}</div>
            {row.original.phone && (
              <div className="text-xs text-muted-foreground">{row.original.phone}</div>
            )}
          </div>
        </div>
      )
    },
  },
  {
    accessorKey: 'status',
    header: 'Status',
    cell: ({ row }) => {
      const status = row.original.status
      // Three kinds: Signed with a scan (green), Signed with no scan (amber: an older upload stored none) and Unsigned.
      return (
        <Badge
          variant={
            status === 'signed' && !signedWithoutScan(row.original) ? 'default' : 'secondary'
          }
          className={consentStatusBadgeClass(row.original)}
        >
          {consentStatusLabel(row.original)}
        </Badge>
      )
    },
    // The whole word, never a substring: "unsigned" contains "signed", so the old test kept the Signed rows when
    // Unsigned was chosen.
    filterFn: (row, id, value) => {
      const status = row.getValue(id)
      return Array.isArray(value) ? value.includes(status) : value === status
    },
  },
  {
    accessorKey: 'uploadedAt',
    header: 'Uploaded At',
    cell: ({ row }) => {
      const uploadedAt = row.original.uploadedAt
      // A date only for a form that was uploaded: an Unsigned patient can carry a date of the row's own, and
      // showing it looked like an upload that had not happened (P2-233).
      if (!uploadedAt || !consentFormUploaded(row.original)) {
        return <span className="text-muted-foreground text-sm">—</span>
      }
      return <div className="text-sm">{format(new Date(uploadedAt), 'MMM dd, yyyy')}</div>
    },
  },
  {
    id: 'actions',
    header: 'Actions',
    cell: ({ row, table }) => {
      interface TableMeta {
        canUpload?: boolean
        canDelete?: boolean
        onView?: (record: OrthoConsent) => void
        onUpload?: (record: OrthoConsent) => void
        onDelete?: (record: OrthoConsent) => void
      }
      const meta = table.options.meta as TableMeta | undefined
      const hasForm = row.original.status === 'signed'
      // The page decides from the permissions the server asks (create / delete); a table that is not
      // told says no, so a button is never drawn for something nobody checked.
      const canUpload = meta?.canUpload === true
      const canDelete = meta?.canDelete === true

      return (
        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              if (meta?.onView) {
                meta.onView(row.original)
              }
            }}
            title="View consent form page"
          >
            <Eye className="h-4 w-4" />
          </Button>
          {hasForm && row.original.consentFormUrl && (
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation()
                window.open(row.original.consentFormUrl!, '_blank')
              }}
              title="Download PDF"
            >
              <Download className="h-4 w-4" />
            </Button>
          )}
          {canUpload && (
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation()
                if (meta?.onUpload) {
                  meta.onUpload(row.original)
                }
              }}
              title="Upload consent form"
            >
              <Upload className="h-4 w-4" />
            </Button>
          )}
          {canDelete && hasForm && (
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => {
                e.stopPropagation()
                if (meta?.onDelete) {
                  meta.onDelete(row.original)
                }
              }}
              title="Delete consent form"
            >
              <Trash2 className="h-4 w-4 text-destructive" />
            </Button>
          )}
        </div>
      )
    },
  },
]

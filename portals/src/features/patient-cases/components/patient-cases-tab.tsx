import { format } from 'date-fns'
import { ChevronRight, FolderOpen, Plus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { ClinicalTreatmentPlanSheet } from '@/features/clinical/components/clinical-treatment-plan-sheet'
import { api } from '@/lib/api-client'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import { Skeleton } from '@/shared/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/components/ui/table'

// ─── Types ────────────────────────────────────────────────────────────────────

export type PatientCase = {
  id: string
  caseNumber: string
  status: 'open' | 'closed'
  planId?: string | null
  /** The plan the case holds, with its title (the server sends both, Task 8.15). */
  plan?: { id: string; title: string } | null
  chiefComplaint: string | null
  createdAt: string
  createdBy: { id: string; name: string } | null
  closedAt: string | null
}

// ─── Component ────────────────────────────────────────────────────────────────

interface Props {
  patientId: string
  /** For the plan sheet's heading; the patient's page knows it. */
  patientName?: string
  canEdit?: boolean
}

export function PatientCasesTab({ patientId, patientName = '', canEdit = true }: Props) {
  const navigate = useNavigate()
  const [cases, setCases] = useState<PatientCase[]>([])
  const [loading, setLoading] = useState(true)
  // A list that could not be read is not a list of nothing: the screen says so and offers Retry
  // instead of "No cases yet" for a patient who has three.
  const [loadError, setLoadError] = useState(false)
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'closed'>('all')
  const [creating, setCreating] = useState(false)
  const [openPlanId, setOpenPlanId] = useState<string | null>(null)

  // Reads the patient's cases and says whether the read worked. A read that threw failed like one
  // the server refused. Only a good read changes the rows, so a refresh that fails keeps the table.
  const fetchCases = useCallback(async (): Promise<boolean> => {
    const params = statusFilter !== 'all' ? `?status=${statusFilter}` : ''
    try {
      const res = await api.get<PatientCase[]>(`/api/patient-cases/patient/${patientId}${params}`)
      if (res.success && Array.isArray(res.data)) {
        setCases(res.data as PatientCase[])
        return true
      }
    } catch {
      // Falls through to "could not read".
    }
    return false
  }, [patientId, statusFilter])

  const load = useCallback(async () => {
    setLoading(true)
    const ok = await fetchCases()
    setLoadError(!ok)
    // Never leave another filter's rows standing under a list that could not be read.
    if (!ok) setCases([])
    setLoading(false)
  }, [fetchCases])

  useEffect(() => {
    load()
  }, [load])

  async function handleCreate() {
    setCreating(true)
    const res = await api.post<PatientCase>('/api/patient-cases', { patientId })
    if (res.success && res.data) {
      const newCase = res.data as PatientCase
      // The server hands back today's empty case when the patient has one (reception confirmed an
      // estimate first, or "New case" was pressed twice), so say which happened.
      toast.success(res.reused ? `Opened today's case ${newCase.caseNumber}` : 'Case created')
      navigate(`/patients/${patientId}/cases/${newCase.id}`)
    } else {
      toast.error((res.error as string) ?? 'Failed to create case')
      setCreating(false)
    }
  }

  function openCase(id: string) {
    navigate(`/patients/${patientId}/cases/${id}`)
  }

  if (loading) {
    return (
      <div className="space-y-2">
        {[...Array(3)].map((_, i) => (
          <Skeleton key={i} className="h-12 w-full rounded-lg" />
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3">
        <Select
          value={statusFilter}
          onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}
        >
          <SelectTrigger className="h-8 w-[130px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All cases</SelectItem>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
        {canEdit && (
          <Button size="sm" onClick={handleCreate} disabled={creating}>
            <Plus className="h-4 w-4 mr-1.5" />
            New case
          </Button>
        )}
      </div>

      {/* Table */}
      {loadError ? (
        <div
          role="alert"
          className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-14 text-center"
        >
          <p className="text-sm font-medium text-destructive-text">
            Could not load cases. Try again.
          </p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Retry
          </Button>
        </div>
      ) : cases.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-14 text-center">
          <FolderOpen className="h-10 w-10 text-muted-foreground/40" />
          <div>
            <p className="font-medium text-muted-foreground">No cases yet</p>
            <p className="text-sm text-muted-foreground/70 mt-1">
              Create a case to start recording medical history.
            </p>
          </div>
        </div>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[130px]">Case ID</TableHead>
                <TableHead>Linked Plan</TableHead>
                <TableHead className="w-[90px]">Status</TableHead>
                <TableHead className="w-[130px]">Created</TableHead>
                {/* Who CREATED the case: a case reception's confirm opened lists the receptionist (P2-234). */}
                <TableHead className="w-[120px]">Created by</TableHead>
                <TableHead className="w-[40px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {cases.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => openCase(c.id)}>
                  <TableCell className="font-mono text-xs font-semibold">{c.caseNumber}</TableCell>
                  <TableCell className="text-sm max-w-xs truncate">
                    {c.plan ? (
                      // The plan's own title, and a click opens the plan in place — as the clinic-wide
                      // Cases tab does — not the case behind the row.
                      <button
                        type="button"
                        className="text-primary hover:underline font-medium text-left truncate w-full"
                        onClick={(e) => {
                          e.stopPropagation()
                          setOpenPlanId(c.plan?.id ?? null)
                        }}
                      >
                        {c.plan.title}
                      </button>
                    ) : (
                      <span className="text-muted-foreground/50 italic">None</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className={
                        c.status === 'open'
                          ? 'text-emerald-700 border-emerald-200 bg-emerald-50 dark:text-emerald-400 dark:border-emerald-900 dark:bg-emerald-950/30'
                          : 'text-muted-foreground'
                      }
                    >
                      {c.status === 'open' ? 'Open' : 'Closed'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {format(new Date(c.createdAt), 'MMM d, yyyy')}
                  </TableCell>
                  <TableCell className="text-sm">{c.createdBy?.name ?? '—'}</TableCell>
                  <TableCell>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {openPlanId && (
        <ClinicalTreatmentPlanSheet
          planId={openPlanId}
          patient={{ id: patientId, name: patientName, patientId: null }}
          open
          onOpenChange={(o) => !o && setOpenPlanId(null)}
          // A refresh that keeps the table (and the open sheet) in place, not the skeleton.
          onPlanUpdated={() => void fetchCases()}
        />
      )}
    </div>
  )
}

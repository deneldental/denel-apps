import { formatDistanceToNow } from 'date-fns'
import { Calendar, CheckCircle2, FileText, Stethoscope, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { NotAvailable } from '@/features/dashboard/components/not-available'
import { UpcomingAppointmentsCard } from '@/features/dashboard/components/upcoming-appointments-card'
import type { AppointmentRow, DoctorStats, RecentMedicalRecord } from '@/features/dashboard/types'
import { stageLabel } from '@/features/patient-cases/stage-labels'
import { authClient } from '@/lib/auth-client'
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/components/ui/avatar'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'
import { formatCompactNumber } from '@/shared/utils/currency'

function getInitials(name: string) {
  return name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)
}

/**
 * "Presenting Complaint · Toothache": the stage's name, then what it says. A row from a backend older than
 * Task 8.15 (the old medical-records shape) has no stage type: it reads "Medical record", with its own
 * diagnosis or complaint when it has one, and never throws.
 */
function recordLine(record: RecentMedicalRecord): string {
  const kind = record.stageType ? stageLabel(record.stageType) : 'Medical record'
  const text = record.summary ?? record.diagnosis ?? record.complaint ?? null
  return text ? `${kind} · ${text}` : kind
}

type DoctorDashboardContentProps = {
  /** `null` when the figures could not be read: the four cards say so instead of showing zeros. */
  stats: DoctorStats | null
  upcomingAppointments: AppointmentRow[]
  recentMedicalRecords: RecentMedicalRecord[]
}

export function DoctorDashboardContent({
  stats,
  upcomingAppointments,
  recentMedicalRecords,
}: DoctorDashboardContentProps) {
  const [firstName, setFirstName] = useState('')

  useEffect(() => {
    let cancelled = false
    authClient.getSession().then(({ data }) => {
      if (cancelled) return
      const u = data?.user as { name?: string } | undefined
      setFirstName(u?.name?.split(' ')[0] ?? '')
    })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* First row: Welcome card = full width */}
      <div className="rounded-2xl border bg-gradient-to-br from-blue-50 to-white dark:from-blue-950/40 dark:to-background p-5 flex flex-col justify-between gap-4 w-full">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            Welcome back{firstName ? `, ${firstName}` : ''} <span aria-hidden>👋</span>
          </h1>
          <p className="text-sm text-muted-foreground">
            Overview of your patients and appointments.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex h-9 items-center rounded-md border bg-background px-3 text-sm font-medium text-muted-foreground">
            Today
          </span>
        </div>
      </div>

      {/* Second row: Stats cards - 4 columns */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* New patients/day — blue */}
        <div className="rounded-xl bg-gradient-to-br from-blue-100/70 to-blue-50/40 dark:from-blue-900/30 dark:to-blue-800/10 p-5 flex items-start justify-between border border-blue-200/60 dark:border-blue-800/40">
          <div className="space-y-2">
            <p className="text-sm font-medium text-blue-700 dark:text-blue-400">New patients/day</p>
            <p className="text-3xl font-bold text-blue-900 dark:text-blue-100">
              {stats ? formatCompactNumber(stats.newPatients) : <NotAvailable />}
            </p>
            {/* The whole clinic's figure, while the three cards beside it are this doctor's own (P2-234). */}
            <p className="text-xs font-medium text-blue-800 dark:text-blue-300">
              Registered at the clinic today
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-700 text-white shadow-sm">
              <Users className="h-5 w-5" />
            </div>
          </div>
        </div>

        {/* Notes to write — green: this doctor's own open notes (a visit's note is written by saving a stage) */}
        <div className="rounded-xl bg-gradient-to-br from-green-100/70 to-green-50/40 dark:from-green-900/30 dark:to-green-800/10 p-5 flex items-start justify-between border border-green-200/60 dark:border-green-800/40">
          <div className="space-y-2">
            <p className="text-sm font-medium text-green-700 dark:text-green-400">Notes to write</p>
            <p className="text-3xl font-bold text-green-900 dark:text-green-100">
              {stats ? formatCompactNumber(stats.pendingMedicalRecords) : <NotAvailable />}
            </p>
            <p className="text-xs font-medium text-green-800 dark:text-green-300">
              Waiting for a note
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-green-700 text-white shadow-sm shrink-0">
            <FileText className="h-5 w-5" />
          </div>
        </div>

        {/* Booked Appointments — orange */}
        <div className="rounded-xl bg-gradient-to-br from-orange-100/70 to-orange-50/40 dark:from-orange-900/30 dark:to-orange-800/10 p-5 flex items-start justify-between border border-orange-200/60 dark:border-orange-800/40">
          <div className="space-y-2">
            <p className="text-sm font-medium text-orange-700 dark:text-orange-400">
              Booked Appointments
            </p>
            <p className="text-3xl font-bold text-orange-900 dark:text-orange-100">
              {stats ? stats.todayBooked : <NotAvailable />}
            </p>
            <p className="text-xs font-medium text-orange-800 dark:text-orange-300">
              Total booked today
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-orange-700 text-white shadow-sm shrink-0">
            <Calendar className="h-5 w-5" />
          </div>
        </div>

        {/* Checked in — purple */}
        <div className="rounded-xl bg-gradient-to-br from-purple-100/70 to-purple-50/40 dark:from-purple-900/30 dark:to-purple-800/10 p-5 flex items-start justify-between border border-purple-200/60 dark:border-purple-800/40">
          <div className="space-y-2">
            <p className="text-sm font-medium text-purple-700 dark:text-purple-400">Checked in</p>
            <p className="text-3xl font-bold text-purple-900 dark:text-purple-100">
              {stats ? stats.todayCheckedIn : <NotAvailable />}
            </p>
            <p className="text-xs font-medium text-purple-800 dark:text-purple-300">
              Checked-in today
            </p>
          </div>
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-purple-700 text-white shadow-sm shrink-0">
            <CheckCircle2 className="h-5 w-5" />
          </div>
        </div>
      </div>

      {/* Third row: Content Grid (6/12 columns) */}
      <div className="grid gap-4 md:grid-cols-2">
        {/* Pending Appointments = max of 5 (the card the receptionist's Overview draws too) */}
        <UpcomingAppointmentsCard
          appointments={upcomingAppointments}
          title="Pending Appointments"
          description="Your scheduled appointments"
          emptyText="No upcoming appointments"
        />

        {/* Recent Medical Records. `min-w-0`: the card is a grid item, and a long Examination line would otherwise
            stretch its column and make the page scroll sideways (Task 8.22). */}
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Stethoscope className="h-5 w-5" />
              Recent Medical Records
            </CardTitle>
            <CardDescription>The stages you saved most recently</CardDescription>
          </CardHeader>
          <CardContent>
            {recentMedicalRecords.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">No medical records yet</div>
            ) : (
              <div className="space-y-3">
                {recentMedicalRecords.slice(0, 5).map((record) => (
                  // Each opens the case the stage was written in, on the patient's page (a row from a
                  // backend older than Task 8.15 names no case: it opens the patient).
                  <Link
                    key={record.id}
                    to={
                      record.caseId
                        ? `/patients/${record.patient.id}/cases/${record.caseId}`
                        : `/patients/${record.patient.id}`
                    }
                    className="flex items-center justify-between gap-3 p-3 rounded-lg border hover:bg-muted/50 transition-colors"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar className="h-10 w-10 shrink-0">
                        {record.patient?.profileImage ? (
                          <AvatarImage src={record.patient.profileImage} />
                        ) : (
                          <AvatarFallback>
                            {getInitials(record.patient?.name ?? '?')}
                          </AvatarFallback>
                        )}
                      </Avatar>
                      <div className="flex-1 min-w-0">
                        <p className="font-medium">{record.patient?.name ?? 'Unknown patient'}</p>
                        <p className="text-sm text-muted-foreground truncate">
                          {recordLine(record)}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm text-muted-foreground">
                        {formatDistanceToNow(new Date(record.createdAt), { addSuffix: true })}
                      </p>
                      {record.caseNumber && (
                        <p className="text-xs text-muted-foreground">{record.caseNumber}</p>
                      )}
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

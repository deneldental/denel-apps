import { format } from 'date-fns'
import { Calendar } from 'lucide-react'
import { Link } from 'react-router-dom'
import { statusLabel } from '@/features/activity/components/shared'
import type { AppointmentRow } from '@/features/dashboard/types'
import { Avatar, AvatarFallback, AvatarImage } from '@/shared/components/ui/avatar'
import { Badge } from '@/shared/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/shared/components/ui/card'
import { useAppointmentTypeLabel } from '@/shared/utils/appointment-type-label'
import { withDoctorTitle } from '@/shared/utils/doctor-title'

function getInitials(name: string) {
  return name
    .split(' ')
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2)
}

/**
 * "Dr. Kofi Mensah": the login's name, else the specialist's login's, else the specialist's own (a doctor
 * made by Add specialist has no login of his own), with the title put in front once (`withDoctorTitle`). The
 * rule of `doctorDisplayName` on the server (backend `lib/doctor-name.ts`). `null` when nobody is named.
 */
function doctorLabel(doctor: AppointmentRow['doctor']): string | null {
  const name = [doctor?.user?.name, doctor?.specialist?.user?.name, doctor?.specialist?.name]
    .map((candidate) => candidate?.trim())
    .find((candidate): candidate is string => Boolean(candidate))
  return name ? withDoctorTitle(name) : null
}

type UpcomingAppointmentsCardProps = {
  appointments: AppointmentRow[]
  title: string
  description: string
  emptyText: string
  /**
   * Say whose visit each row is and what kind (Task 8.18, P2-104). The receptionist sees every doctor's
   * visits; a doctor's own card does not say whose, it is his.
   */
  showDoctor?: boolean
  className?: string
}

/**
 * The Overview's card of the next five visits, one design for the doctor's Overview and the receptionist's:
 * each row opens the patient (`/patients/<patient.id>`) and shows the time and the visit's status.
 */
export function UpcomingAppointmentsCard({
  appointments,
  title,
  description,
  emptyText,
  showDoctor = false,
  className,
}: UpcomingAppointmentsCardProps) {
  // The visit's type as the clinic wrote it ("Check-up"), not the stored name; read only where it is shown
  // and only when there is a visit to name.
  const typeLabel = useAppointmentTypeLabel({ enabled: showDoctor && appointments.length > 0 })

  /** "Dr. Kofi Mensah · Check-up": whose visit it is and what kind, each only when it is known. */
  const detailOf = (appointment: AppointmentRow): string =>
    [doctorLabel(appointment.doctor), appointment.type ? typeLabel(appointment.type) : null]
      .filter(Boolean)
      .join(' · ')

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Calendar className="h-5 w-5" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {appointments.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">{emptyText}</div>
        ) : (
          <div className="space-y-3">
            {appointments.slice(0, 5).map((appointment) => {
              const detail = showDoctor ? detailOf(appointment) : ''
              return (
                <Link
                  key={appointment.id}
                  to={`/patients/${appointment.patient.id}`}
                  className="flex items-center justify-between p-3 rounded-lg border hover:bg-muted/50 transition-colors"
                >
                  <div className="flex items-center gap-3">
                    <Avatar className="h-10 w-10">
                      {appointment.patient.profileImage ? (
                        <AvatarImage src={appointment.patient.profileImage} />
                      ) : (
                        <AvatarFallback>{getInitials(appointment.patient.name)}</AvatarFallback>
                      )}
                    </Avatar>
                    <div>
                      <p className="font-medium">{appointment.patient.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {format(new Date(appointment.date), "MMM d, yyyy 'at' h:mm a")}
                      </p>
                      {detail ? <p className="text-sm text-muted-foreground">{detail}</p> : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="secondary">{statusLabel(appointment.status)}</Badge>
                  </div>
                </Link>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

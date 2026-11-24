// Shared dashboard types. Backend response shapes that flow through the
// page-level loader and into the per-role content components.

export type DashboardPeriod = 'day' | 'week' | 'month'

export type AdminStats = {
  totalPatients: number
  totalRevenue: number
  totalExpenses: number
  checkedIn: number
  booked: number
}

export type ReceptionistStats = {
  totalPatients: number
  todayPayments: number
  todayExpenses: number
  todayCheckedIn: number
  todayBooked: number
}

export type DoctorStats = {
  newPatients: number
  signedConsentForms: number
  pendingMedicalRecords: number
  todayCheckedIn: number
  todayBooked: number
}

export type AppointmentRow = {
  id: string
  date: Date | string
  status: string
  type?: string
  confirmationResponse?: string | null
  /** When the visit's confirmation text was last sent (ISO), or null when it never was (P2-174). */
  confirmationSentAt?: string | null
  patient: {
    id: string
    name: string
    phone: string | null
    profileImage?: string | null
  }
  doctor?: {
    id?: string
    user?: { name: string } | null
    // A doctor made by Add specialist has no login of his own: the specialist's name, or the name of the
    // specialist's login, is his (the shapes `doctorDisplayName` reads on the server).
    specialist?: { name?: string | null; user?: { name?: string | null } | null } | null
  }
  [key: string]: unknown
}

export type RecentReport = {
  id: string
  reportDate: Date | string
  totalPayments: number
  totalExpenses: number
  checkedInCount: number
  newPatientsCount: number
  submittedBy: { name: string | null; email: string | null } | null
}

export type LowStockItem = {
  id: string
  name: string
  stockQuantity: number
  reorderLevel: number | null
  unit: string | null
  type: 'inventory' | 'product' | string
}

export type BirthdayItem = {
  id: string
  name: string
  phone: string | null
  profileImage: string | null
  dob: Date | string
  type: 'birthday'
  date: Date | string
  isToday: boolean
  isTomorrow: boolean
}

export type FollowupItem = {
  id: string
  name: string
  phone: string | null
  profileImage: string | null
  type: 'followup'
  date: Date | string
  appointmentId: string
}

export type AlertsPayload = { birthdays: BirthdayItem[]; followups: FollowupItem[] }

/**
 * One of the doctor's latest case stages (`GET /api/dashboard/recent-medical-records`, Task 8.15): the
 * card used to list rows of the old `medical_records` table, which nothing writes any more.
 */
export type RecentMedicalRecord = {
  /** The stage's id. */
  id: string
  /** The case the stage was written in: where the card links to. */
  caseId: string
  caseNumber: string
  /** The stage's key (`presenting_complaint`, `review`, …); `stageLabel` gives its name. */
  stageType: string
  /** One line of what it says (the first complaint, the first diagnosis, …), or null. */
  summary: string | null
  visitDate: string
  createdAt: Date | string
  patient: { id: string; name: string; profileImage: string | null }
  /** Who saved it. */
  doctor?: { id: string | null; user: { name: string } }
  /**
   * Only on a row from a backend older than Task 8.15 (the old `medical_records` shape, which has no
   * `caseId` or `stageType`): the card reads them as a fallback and never depends on them.
   */
  diagnosis?: string | null
  complaint?: string | null
}

export type OverduePaymentPlan = {
  id: string
  patient: {
    id: string
    name: string
    phone: string | null
    /** Who a child's reminder is addressed to (Task 8.9); older API responses may omit it. */
    guardianName?: string | null
    guardianPhone: string | null
    isChild: boolean
  }
  totalAmount: number
  amountPerInstallment: number | null
  paymentFrequency: string | null
  startDate: Date | string
  payments: Array<{ amount: number; status: string }>
  /** Server-authoritative overdue amount. Older API responses may omit. */
  overdueAmount?: number
}

// ── Action items (recare due / reminders / unconfirmed appts) ────────────────

export type RecareDueItem = {
  id: string
  patientId: string
  recallReason: string | null
  recallDueDate: string
  status: string
  contactedAt: string | null
  patient?: { id: string; name: string; phone: string | null; patientId: string | null }
}

export type Reminder = {
  id: string
  patientId: string | null
  title: string
  reminderDate: string
  status: string
  assignedToId: string | null
  /** 'patient' (default) | 'specialist' — Phase 4 polymorphic target. */
  targetType?: 'patient' | 'specialist'
  targetSpecialistId?: string | null
  patient?: { id: string; name: string; phone: string | null; patientId: string | null } | null
  targetSpecialist?: { id: string; name: string; contactPhone: string | null } | null
}

export type ActionItemsData = {
  recalls: RecareDueItem[]
  reminders: Reminder[]
  unconfirmedAppts: AppointmentRow[]
}

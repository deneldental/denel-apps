import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { DashboardContent } from '@/features/dashboard/components/dashboard-content'
import { DoctorDashboardContent } from '@/features/dashboard/components/doctor-dashboard-content'
import { ReceptionistDashboardContent } from '@/features/dashboard/components/receptionist-dashboard-content'
import { fetchActionItems } from '@/features/dashboard/hooks/use-action-items'
import type {
  ActionItemsData,
  AdminStats,
  AlertsPayload,
  AppointmentRow,
  DashboardPeriod,
  DoctorStats,
  LowStockItem,
  OverduePaymentPlan,
  RecentMedicalRecord,
  RecentReport,
  ReceptionistStats,
} from '@/features/dashboard/types'
import {
  getBirthdaysAndFollowups,
  getDashboardStats,
  getDoctorDashboardStats,
  getLowStockItems,
  getRecentMedicalRecords,
  getRecentReports,
  getReceptionistDashboardStats,
  getUpcomingAppointments,
} from '@/lib/actions/dashboard'
import { getOverduePaymentPlans } from '@/lib/actions/payment-plans'
import { useLoading } from '@/lib/loading-context'
import { isReceptionistRole } from '@/shared/hooks/use-is-receptionist'
import { usePermissions } from '@/shared/hooks/use-permissions'

// There are no "empty stats" here on purpose: a stats figure the page could not read is `null`, and the
// cards say "Not available to you". It used to be zeros ("0 patients, GH₵0 revenue"), which a person
// reads as a quiet day, not as a refused read.
const EMPTY_ALERTS: AlertsPayload = { birthdays: [], followups: [] }
const EMPTY_ACTION_ITEMS: ActionItemsData = {
  recalls: [],
  reminders: [],
  unconfirmedAppts: [],
}

export default function DashboardPage() {
  const {
    hasPermission,
    isLoading: permissionsLoading,
    isAdmin,
    roleId,
    roleName,
  } = usePermissions()
  // The receptionist's Overview and its endpoint (`/api/dashboard/receptionist/stats`) are chosen by
  // the ROLE, as the endpoint is: guessing "can book, cannot read medical records" sent the seeded
  // Receptionist (who reads medical records) to the administrator's layout and its admin-only `/stats`.
  // A permission given to her on top does not change which Overview she gets. The rule is shared with
  // the in-clinic bell (`useIsReceptionist`), which rings for her alone.
  const isReceptionist = isReceptionistRole({ isAdmin, roleId })
  const isDoctor =
    !isAdmin &&
    !isReceptionist &&
    hasPermission('medical_records', 'read') &&
    !hasPermission('appointments', 'create')

  const { setIsLoading } = useLoading()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const periodParam = searchParams.get('period')
  const period: DashboardPeriod =
    periodParam === 'day' || periodParam === 'week' || periodParam === 'month'
      ? periodParam
      : 'month'

  // The page draws nothing until its first read has finished, so a card never says "Not available" (or
  // anything else) for a figure that is only on its way.
  const [loaded, setLoaded] = useState(false)

  const [doctorStats, setDoctorStats] = useState<DoctorStats | null>(null)
  const [upcomingAppointments, setUpcomingAppointments] = useState<AppointmentRow[]>([])
  const [recentMedicalRecords, setRecentMedicalRecords] = useState<RecentMedicalRecord[]>([])

  const [receptionistStats, setReceptionistStats] = useState<ReceptionistStats | null>(null)
  const [adminStats, setAdminStats] = useState<AdminStats | null>(null)
  const [recentReports, setRecentReports] = useState<RecentReport[]>([])
  const [lowStockItems, setLowStockItems] = useState<LowStockItem[]>([])
  const [birthdaysAndFollowups, setBirthdaysAndFollowups] = useState<AlertsPayload>(EMPTY_ALERTS)
  const [overduePayments, setOverduePayments] = useState<OverduePaymentPlan[]>([])
  const [actionItems, setActionItems] = useState<ActionItemsData>(EMPTY_ACTION_ITEMS)

  // Silent refetch after mutations — does NOT toggle the global loading
  // overlay (only the initial useEffect does).
  const reloadActionItems = useCallback(async () => {
    if (!isAdmin && !isReceptionist) return
    const next = await fetchActionItems(isAdmin)
    setActionItems(next)
  }, [isAdmin, isReceptionist])

  const load = useCallback(async () => {
    if (permissionsLoading) return

    try {
      if (isDoctor) {
        const [statsResult, appointmentsResult, medicalRecordsResult] = await Promise.all([
          getDoctorDashboardStats(),
          getUpcomingAppointments(10),
          getRecentMedicalRecords(10),
        ])
        setDoctorStats(statsResult as DoctorStats | null)
        setUpcomingAppointments((appointmentsResult as AppointmentRow[]) ?? [])
        setRecentMedicalRecords((medicalRecordsResult as RecentMedicalRecord[]) ?? [])
        return
      }

      if (isReceptionist) {
        const [
          statsResult,
          appointmentsResult,
          lowStockResult,
          birthdaysResult,
          overdueResult,
          actionItemsResult,
          recentReportsResult,
        ] = await Promise.all([
          // Reception stat cards are always "today" — the period switcher was
          // removed so the card labels ("Today's Payments", …) can't disagree
          // with the numbers underneath them.
          getReceptionistDashboardStats('day'),
          getUpcomingAppointments(10),
          getLowStockItems(10),
          getBirthdaysAndFollowups(),
          getOverduePaymentPlans(),
          fetchActionItems(false),
          getRecentReports(7),
        ])
        setReceptionistStats(statsResult as ReceptionistStats | null)
        setUpcomingAppointments((appointmentsResult as AppointmentRow[]) ?? [])
        setLowStockItems((lowStockResult as LowStockItem[]) ?? [])
        setBirthdaysAndFollowups((birthdaysResult as AlertsPayload) ?? EMPTY_ALERTS)
        setOverduePayments((overdueResult as OverduePaymentPlan[]) ?? [])
        setActionItems(actionItemsResult ?? EMPTY_ACTION_ITEMS)
        setRecentReports((recentReportsResult as RecentReport[]) ?? [])
        return
      }

      // `/api/dashboard/stats` is the administrator's: any other role that lands on this layout (a
      // custom role) is not sent to be refused, and its four stat cards say so (a null read).
      const statsFunction = () => (isAdmin ? getDashboardStats(period) : Promise.resolve(null))
      const upcomingPromise = Promise.resolve([] as AppointmentRow[])

      const [
        statsResult,
        appointmentsResult,
        recentReportsResult,
        lowStockResult,
        birthdaysResult,
        overdueResult,
        actionItemsResult,
      ] = await Promise.all([
        statsFunction(),
        upcomingPromise,
        getRecentReports(7),
        getLowStockItems(10),
        getBirthdaysAndFollowups(),
        getOverduePaymentPlans(),
        isAdmin ? fetchActionItems(true) : Promise.resolve(EMPTY_ACTION_ITEMS),
      ])

      setUpcomingAppointments((appointmentsResult as AppointmentRow[]) ?? [])
      setRecentReports((recentReportsResult as RecentReport[]) ?? [])
      setLowStockItems((lowStockResult as LowStockItem[]) ?? [])
      setBirthdaysAndFollowups((birthdaysResult as AlertsPayload) ?? EMPTY_ALERTS)
      setOverduePayments((overdueResult as OverduePaymentPlan[]) ?? [])
      setActionItems(actionItemsResult ?? EMPTY_ACTION_ITEMS)

      setAdminStats(statsResult as AdminStats | null)
    } catch (err) {
      console.error('[Dashboard] Failed to load dashboard data:', err)
    } finally {
      setIsLoading(false)
      setLoaded(true)
    }
  }, [period, setIsLoading, isDoctor, isReceptionist, isAdmin, permissionsLoading])

  useEffect(() => {
    if (permissionsLoading) return
    setIsLoading(true)
    load()
  }, [load, setIsLoading, permissionsLoading])

  // Nothing to draw until the first read is over (and permissions are known, which `load` waits for).
  if (!loaded) return null

  if (isDoctor) {
    return (
      <DoctorDashboardContent
        stats={doctorStats}
        upcomingAppointments={upcomingAppointments}
        recentMedicalRecords={recentMedicalRecords}
      />
    )
  }

  if (isReceptionist) {
    return (
      <ReceptionistDashboardContent
        stats={receptionistStats}
        upcomingAppointments={upcomingAppointments}
        lowStockItems={lowStockItems}
        birthdaysAndFollowups={birthdaysAndFollowups}
        overduePayments={overduePayments}
        recentReports={recentReports}
        actionItems={actionItems}
        onReloadActionItems={reloadActionItems}
        onReload={load}
      />
    )
  }

  return (
    <DashboardContent
      stats={adminStats}
      recentReports={recentReports}
      lowStockItems={lowStockItems}
      birthdaysAndFollowups={birthdaysAndFollowups}
      overduePayments={overduePayments}
      period={period}
      hidePeriodSwitcher={false}
      actionItems={actionItems}
      onReloadActionItems={reloadActionItems}
      onReload={load}
    />
  )
}

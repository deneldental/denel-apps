import { addDays, endOfDay, isSameDay, startOfDay, subDays } from 'date-fns'
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { getDb } from '../db'
import {
  appointments,
  caseStages,
  dailyReports,
  expenses,
  items,
  orthoConsentForms,
  patientCases,
  patients,
  payments,
  pendingMedicalRecords,
  user as userTable,
} from '../db/schema'
import { appointmentDayFigures } from '../lib/appointment-day-figures'
import { APPOINTMENT_ANSWER_COLUMNS } from '../lib/appointment-doctor'
import { LIVE_APPOINTMENT_STATUSES } from '../lib/appointment-status'
import { cache } from '../lib/cache'
import { resolveDoctorIdForUser } from '../lib/doctor-identity'
import { logError } from '../lib/logger'
import { ACTIONS, MODULES, ROLES } from '../lib/modules'
import { hasRealBirthdayWhere } from '../lib/patient-birthday'
import { activePatientsOnly, patientVisibleSql } from '../lib/patient-visibility'
import { type AuthUser, checkPermission, getCurrentUser } from '../lib/rbac'
import { dayKey, receivedOn } from '../lib/received-payments'
import { getLowStockThreshold } from '../lib/settings-store'
import { stageSummaryText } from '../lib/stage-summary'
import type { HonoEnv } from '../lib/types'

const dashboardApp = new Hono<HonoEnv>()

// Stats endpoints are read-heavy and tolerate 30s of staleness for KPIs.
const STATS_CACHE_TTL_SECONDS = 30

async function memoizedStats<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const cached = cache.get<T>(key)
  if (cached !== null) return cached
  const fresh = await compute()
  cache.set(key, fresh, STATS_CACHE_TTL_SECONDS)
  return fresh
}

// Admin sees clinic-wide revenue/expense; others must not.
function isAdminUser(user: AuthUser): boolean {
  return user.roleId === ROLES.ADMIN
}

function isDoctorUser(user: AuthUser): boolean {
  return user.roleId === ROLES.DOCTOR
}

function isReceptionistUser(user: AuthUser): boolean {
  return user.roleId === ROLES.RECEPTIONIST
}

// An alert or a count is a to-do prompt, so the Overview leaves an ARCHIVED patient out of every count, card and
// alert for EVERYONE, the Administrator included (Task 8.20-B2a; the Administrator reaches an archived patient
// from Patient Records). The answer therefore does not depend on who asks, and the stats caches below keep keys
// that name a period or a doctor only. `activePatientsOnly()` is for a query that reads `patients`; for a table
// keyed by a patient id these name no viewer, and a missing viewer is a non-administrator in `patientVisibleSql`.
const ofActivePatients = (patientIdColumn: Parameters<typeof patientVisibleSql>[0]) =>
  patientVisibleSql(patientIdColumn, null)

type Period = 'day' | 'week' | 'month'

function resolvePeriod(raw: string | undefined, fallback: Period): Period {
  return raw === 'day' || raw === 'week' || raw === 'month' ? raw : fallback
}

function windowForPeriod(period: Period): { startDate: Date; endDate: Date } {
  const now = new Date()
  const endDate = endOfDay(now)
  switch (period) {
    case 'day':
      return { startDate: startOfDay(now), endDate }
    case 'week':
      return { startDate: startOfDay(subDays(now, 7)), endDate }
    default:
      return { startDate: startOfDay(subDays(now, 30)), endDate }
  }
}

dashboardApp.get('/stats', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!isAdminUser(user)) return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const period = resolvePeriod(c.req.query('period'), 'month')
  const db = getDb(process.env.DATABASE_URL!)
  const { startDate, endDate } = windowForPeriod(period)

  try {
    const data = await memoizedStats(`dashboard:stats:admin:${period}`, async () => {
      const [totalPatientsResult, totalRevenueResult, totalExpensesResult, appointmentsStats] =
        await Promise.all([
          db
            .select({ count: sql<number>`cast(count(*) as integer)` })
            .from(patients)
            .where(
              and(
                gte(patients.createdAt, startDate),
                lte(patients.createdAt, endDate),
                activePatientsOnly()
              )
            ),
          // Money received: the one definition (lib/received-payments.ts), by payment day.
          db
            .select({ total: sql<number>`cast(coalesce(sum(${payments.amount}), 0) as integer)` })
            .from(payments)
            .where(receivedOn(dayKey(startDate), dayKey(endDate))),
          db
            .select({ total: sql<number>`cast(coalesce(sum(${expenses.amount}), 0) as integer)` })
            .from(expenses)
            .where(
              and(
                gte(expenses.date, startDate),
                lte(expenses.date, endDate),
                // Option A: only expenses ON THE BOOKS count (matches the GL P&L).
                sql`EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_doc_type = 'expense' AND je.is_reversal = false AND je.source_doc_id = ${expenses.id})`
              )
            ),
          db
            .select({ status: appointments.status, count: sql<number>`cast(count(*) as integer)` })
            .from(appointments)
            .where(
              and(
                gte(appointments.date, startDate),
                lte(appointments.date, endDate),
                ofActivePatients(appointments.patientId)
              )
            )
            .groupBy(appointments.status),
        ])

      // Booked and arrived: one rule for every Overview (lib/appointment-day-figures.ts).
      const { booked, arrived } = appointmentDayFigures(appointmentsStats)

      return {
        totalPatients: totalPatientsResult[0]?.count || 0,
        totalRevenue: totalRevenueResult[0]?.total || 0,
        totalExpenses: totalExpensesResult[0]?.total || 0,
        checkedIn: arrived,
        booked,
      }
    })

    return c.json({ success: true, data })
  } catch (error) {
    logError(error, { route: 'dashboard.stats', userId: user.id, period })
    return c.json({ error: 'Failed to fetch stats', code: 'DASHBOARD_STATS_FAILED' }, 500)
  }
})

dashboardApp.get('/doctor/stats', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!isDoctorUser(user) && !isAdminUser(user))
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const now = new Date()
  const todayStart = startOfDay(now)
  const todayEnd = endOfDay(now)

  try {
    // A doctor's cards are his own (Task 8.15): his visits, the notes he has to write. The doctor row is
    // reached through either shape a doctor takes (a login, or a specialist). A doctor with no doctor
    // row has none of either. The administrator, who is no doctor, sees the clinic's, as before.
    const ownDoctor = isDoctorUser(user)
    const doctorId = ownDoctor ? await resolveDoctorIdForUser(db, user.id) : null
    const nobodys = ownDoctor && !doctorId

    // The answer is memoised, so the key names whose figures it holds: two doctors must never be
    // handed each other's.
    const data = await memoizedStats(
      `dashboard:stats:doctor:${ownDoctor ? (doctorId ?? 'none') : 'all'}`,
      async () => {
        const [newPatients, signedConsentForms, pendingMedicalRecordsCount, todayAppointments] =
          await Promise.all([
            db
              .select({ count: sql<number>`cast(count(*) as integer)` })
              .from(patients)
              .where(
                and(
                  gte(patients.createdAt, todayStart),
                  lte(patients.createdAt, todayEnd),
                  activePatientsOnly()
                )
              ),
            db
              .select({ count: sql<number>`cast(count(*) as integer)` })
              .from(orthoConsentForms)
              .where(
                and(
                  eq(orthoConsentForms.status, 'signed'),
                  ofActivePatients(orthoConsentForms.patientId)
                )
              ),
            nobodys
              ? Promise.resolve([{ count: 0 }])
              : db
                  .select({ count: sql<number>`cast(count(*) as integer)` })
                  .from(pendingMedicalRecords)
                  .where(
                    and(
                      eq(pendingMedicalRecords.status, 'pending'),
                      doctorId ? eq(pendingMedicalRecords.doctorId, doctorId) : undefined,
                      ofActivePatients(pendingMedicalRecords.patientId)
                    )
                  ),
            nobodys
              ? Promise.resolve([] as Array<{ status: string; count: number }>)
              : db
                  .select({
                    status: appointments.status,
                    count: sql<number>`cast(count(*) as integer)`,
                  })
                  .from(appointments)
                  .where(
                    and(
                      gte(appointments.date, todayStart),
                      lte(appointments.date, todayEnd),
                      doctorId ? eq(appointments.doctorId, doctorId) : undefined,
                      ofActivePatients(appointments.patientId)
                    )
                  )
                  .groupBy(appointments.status),
          ])

        // Booked and arrived: one rule for every Overview (lib/appointment-day-figures.ts).
        const { booked, arrived } = appointmentDayFigures(todayAppointments)

        return {
          newPatients: newPatients[0]?.count || 0,
          signedConsentForms: signedConsentForms[0]?.count || 0,
          pendingMedicalRecords: pendingMedicalRecordsCount[0]?.count || 0,
          todayCheckedIn: arrived,
          todayBooked: booked,
        }
      }
    )

    return c.json({ success: true, data })
  } catch (error) {
    logError(error, { route: 'dashboard.doctor.stats', userId: user.id })
    return c.json({ error: 'Failed to fetch doctor stats', code: 'DOCTOR_STATS_FAILED' }, 500)
  }
})

dashboardApp.get('/receptionist/stats', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!isReceptionistUser(user) && !isAdminUser(user))
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const period = resolvePeriod(c.req.query('period'), 'day')
  const db = getDb(process.env.DATABASE_URL!)
  const { startDate, endDate } = windowForPeriod(period)

  try {
    const data = await memoizedStats(`dashboard:stats:receptionist:${period}`, async () => {
      const [totalPatients, paymentsTotal, expensesTotal, appointmentsStats] = await Promise.all([
        // Total Patients is the patients the list holds: an archived patient is not one of them (it used to
        // say 8 where the list held 7).
        db
          .select({ count: sql<number>`cast(count(*) as integer)` })
          .from(patients)
          .where(activePatientsOnly()),
        // Money received: the one definition (lib/received-payments.ts), by payment day.
        db
          .select({ total: sql<number>`cast(coalesce(sum(${payments.amount}), 0) as integer)` })
          .from(payments)
          .where(receivedOn(dayKey(startDate), dayKey(endDate))),
        db
          .select({ total: sql<number>`cast(coalesce(sum(${expenses.amount}), 0) as integer)` })
          .from(expenses)
          .where(
            and(
              gte(expenses.date, startDate),
              lte(expenses.date, endDate),
              // Option A: only expenses ON THE BOOKS count (matches the GL P&L).
              sql`EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_doc_type = 'expense' AND je.is_reversal = false AND je.source_doc_id = ${expenses.id})`
            )
          ),
        db
          .select({ status: appointments.status, count: sql<number>`cast(count(*) as integer)` })
          .from(appointments)
          .where(
            and(
              gte(appointments.date, startDate),
              lte(appointments.date, endDate),
              ofActivePatients(appointments.patientId)
            )
          )
          .groupBy(appointments.status),
      ])

      // Booked and arrived: one rule for every Overview (lib/appointment-day-figures.ts).
      const { booked, arrived } = appointmentDayFigures(appointmentsStats)

      return {
        totalPatients: totalPatients[0]?.count || 0,
        todayPayments: paymentsTotal[0]?.total || 0,
        todayExpenses: expensesTotal[0]?.total || 0,
        todayCheckedIn: arrived,
        todayBooked: booked,
      }
    })

    return c.json({ success: true, data })
  } catch (error) {
    logError(error, { route: 'dashboard.receptionist.stats', userId: user.id, period })
    return c.json(
      { error: 'Failed to fetch receptionist stats', code: 'RECEPTIONIST_STATS_FAILED' },
      500
    )
  }
})

dashboardApp.get('/upcoming-appointments', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.APPOINTMENTS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const limit = parseInt(c.req.query('limit') || '10', 10)
  const db = getDb(process.env.DATABASE_URL!)
  const now = new Date()

  try {
    // Visits still to be seen, or being seen, from today: every pre-arrival status, checked in and in
    // the chair — never completed, cancelled or no-show (Task 8.15). A doctor sees his own; the
    // receptionist and the administrator, who book for every doctor, see every doctor's.
    let doctorId: string | null = null
    if (isDoctorUser(user)) {
      doctorId = await resolveDoctorIdForUser(db, user.id)
      if (!doctorId) return c.json({ success: true, data: [] })
    }
    const data = await db.query.appointments.findMany({
      where: and(
        gte(appointments.date, startOfDay(now)),
        inArray(appointments.status, [...LIVE_APPOINTMENT_STATUSES]),
        doctorId ? eq(appointments.doctorId, doctorId) : undefined,
        ofActivePatients(appointments.patientId)
      ),
      orderBy: [asc(appointments.date)],
      limit,
      // Every column of the visit but the confirm link's token (APPOINTMENT_ANSWER_COLUMNS).
      columns: APPOINTMENT_ANSWER_COLUMNS,
      with: {
        // The Overview card links a row to `/patients/<patient.id>` and draws the patient's photo
        // (`AppointmentRow`, portal `features/dashboard/types.ts`): the route sends what that type promises.
        patient: { columns: { id: true, name: true, phone: true, profileImage: true } },
        // The card says whose visit each row is (the receptionist's Overview, Task 8.18). A doctor made by Add
        // specialist has no login of his own, so his name is the specialist's (or the specialist's login's), and
        // the route loads it the way the public confirm route does. Named columns only, as the portal's
        // `AppointmentRow.doctor` reads them (`id`, `user.name`, `specialist.name`, `specialist.user.name`): the
        // whole `doctors` row, the specialist's TIN, payout and bank details and the login's e-mail and role used
        // to go out to everyone who may read the list.
        doctor: {
          columns: { id: true },
          with: {
            user: { columns: { name: true } },
            specialist: { columns: { name: true }, with: { user: { columns: { name: true } } } },
          },
        },
      },
    })
    return c.json({ success: true, data })
  } catch (error) {
    logError(error, { route: 'dashboard.upcoming-appointments', userId: user.id })
    return c.json(
      { error: 'Failed to fetch upcoming appointments', code: 'UPCOMING_APPTS_FAILED' },
      500
    )
  }
})

dashboardApp.get('/recent-reports', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.REPORTS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const limit = parseInt(c.req.query('limit') || '7', 10)
  const db = getDb(process.env.DATABASE_URL!)

  try {
    const data = await db.query.dailyReports.findMany({
      orderBy: [desc(dailyReports.reportDate)],
      limit,
      with: { submittedBy: true },
    })
    return c.json({ success: true, data })
  } catch (error) {
    logError(error, { route: 'dashboard.recent-reports', userId: user.id })
    return c.json({ error: 'Failed to fetch recent reports', code: 'RECENT_REPORTS_FAILED' }, 500)
  }
})

dashboardApp.get('/low-stock', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.INVENTORY as string, ACTIONS.READ as string)))
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const limit = parseInt(c.req.query('limit') || '10', 10)
  const db = getDb(process.env.DATABASE_URL!)

  try {
    const threshold = await getLowStockThreshold(db)

    // §12.1 — single low-stock query over the unified catalog (was a separate
    // products + inventory union); `source` carries the legacy product|inventory tag.
    const all = await db
      .select({
        id: items.id,
        name: items.name,
        stockQuantity: items.stockQuantity,
        reorderLevel: items.reorderLevel,
        unit: items.unit,
        type: sql<string>`coalesce(${items.source}, 'item')`,
      })
      .from(items)
      .where(lte(items.stockQuantity, threshold))
      .orderBy(asc(items.stockQuantity))
      .limit(limit)
    return c.json({ success: true, data: all })
  } catch (error) {
    logError(error, { route: 'dashboard.low-stock', userId: user.id })
    return c.json({ error: 'Failed to fetch low stock', code: 'LOW_STOCK_FAILED' }, 500)
  }
})

dashboardApp.get('/recent-medical-records', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (
    !(await checkPermission(c, user.id, MODULES.MEDICAL_RECORDS as string, ACTIONS.READ as string))
  )
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const limit = parseInt(c.req.query('limit') || '10', 10)
  const db = getDb(process.env.DATABASE_URL!)

  try {
    // The doctor's latest live case stages (Task 8.15, P2-28): this used to read the old
    // `medical_records` table, which nothing writes any more. A doctor sees the ones he wrote, the
    // administrator the clinic's. Anyone else who holds `medical_records:read` (the receptionist, through
    // the clinical bundle) gets an empty list: a line from every clinical stage is not for the front desk.
    // A removed stage, or one of a removed case, is not listed.
    if (!isDoctorUser(user) && !isAdminUser(user)) return c.json({ success: true, data: [] })

    const rows = await db
      .select({
        id: caseStages.id,
        caseId: caseStages.caseId,
        caseNumber: patientCases.caseNumber,
        stageType: caseStages.stageType,
        data: caseStages.data,
        visitDate: caseStages.visitDate,
        createdAt: caseStages.createdAt,
        authorId: caseStages.createdById,
        authorName: userTable.name,
        patientId: patients.id,
        patientName: patients.name,
        patientImage: patients.profileImage,
      })
      .from(caseStages)
      .innerJoin(patientCases, eq(caseStages.caseId, patientCases.id))
      .innerJoin(patients, eq(patientCases.patientId, patients.id))
      .leftJoin(userTable, eq(caseStages.createdById, userTable.id))
      .where(
        and(
          isNull(caseStages.deletedAt),
          isNull(patientCases.deletedAt),
          isDoctorUser(user) ? eq(caseStages.createdById, user.id) : undefined,
          // The card links each stage to its patient: an archived patient's are left out for everyone.
          activePatientsOnly()
        )
      )
      .orderBy(desc(caseStages.createdAt))
      .limit(Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 10)

    const data = rows.map((r) => ({
      id: r.id,
      caseId: r.caseId,
      caseNumber: r.caseNumber,
      stageType: r.stageType,
      summary: stageSummaryText(r.stageType, r.data),
      visitDate: r.visitDate,
      createdAt: r.createdAt,
      patient: { id: r.patientId, name: r.patientName, profileImage: r.patientImage },
      // Who wrote it, in the shape the card always carried.
      doctor: { id: r.authorId, user: { name: r.authorName ?? '' } },
    }))
    return c.json({ success: true, data })
  } catch (error) {
    logError(error, { route: 'dashboard.recent-medical-records', userId: user.id })
    return c.json(
      { error: 'Failed to fetch recent medical records', code: 'RECENT_RECORDS_FAILED' },
      500
    )
  }
})

dashboardApp.get('/alerts', async (c) => {
  const user = await getCurrentUser(c)
  if (!user) return c.json({ error: 'Not authenticated' }, 401)
  if (!(await checkPermission(c, user.id, MODULES.PATIENTS as string, ACTIONS.READ as string)))
    return c.json({ error: 'Forbidden', code: 'FORBIDDEN' }, 403)

  const db = getDb(process.env.DATABASE_URL!)
  const now = new Date()
  const sevenDaysFromNow = addDays(now, 7)

  try {
    // Birthdays: do the MM-DD window filtering in SQL so we don't pull the
    // entire patients table into memory. Handles the year-end wrap (e.g. now
    // is Dec 28 → window ends Jan 4) via the OR branch.
    const todayMd = `${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`
    const endMd = `${(sevenDaysFromNow.getMonth() + 1).toString().padStart(2, '0')}-${sevenDaysFromNow.getDate().toString().padStart(2, '0')}`
    const wraps = todayMd > endMd
    // The OR is in parentheses: it sits next to the date check below in an AND, and `a OR b AND c` would
    // let a patient born on 30 December 1850 through.
    const inWindow = wraps
      ? sql`(to_char(${patients.dob}, 'MM-DD') >= ${todayMd}
                OR to_char(${patients.dob}, 'MM-DD') <= ${endMd})`
      : sql`to_char(${patients.dob}, 'MM-DD') BETWEEN ${todayMd} AND ${endMd}`

    // A placeholder date of birth (1900-01-01, what an online booking's patient is stored with) is no
    // birthday: `hasRealBirthdayWhere` leaves it out (final-fix V-11). Nor is an archived patient's: an alert
    // is a to-do prompt, and the card offers a Call link (Task 8.20-B2a).
    const birthdayRows = await db
      .select({
        id: patients.id,
        name: patients.name,
        phone: patients.phone,
        dob: patients.dob,
        profileImage: patients.profileImage,
      })
      .from(patients)
      .where(and(inWindow, hasRealBirthdayWhere(), activePatientsOnly()))

    const upcomingBirthdays = birthdayRows.map((p) => {
      const dob = new Date(p.dob!)
      let bday = new Date(now.getFullYear(), dob.getMonth(), dob.getDate())
      if (bday < startOfDay(now))
        bday = new Date(now.getFullYear() + 1, dob.getMonth(), dob.getDate())
      return {
        ...p,
        type: 'birthday' as const,
        date: bday,
        isToday: isSameDay(bday, now),
        isTomorrow: isSameDay(bday, addDays(now, 1)),
      }
    })

    const followupDate = subDays(now, 30)
    // The newest ten, among visits of patients who are not archived: the condition is in the query, so an
    // archived patient does not use up one of the ten places.
    const completedApps = await db.query.appointments.findMany({
      where: and(
        gte(appointments.date, followupDate),
        lte(appointments.date, now),
        eq(appointments.status, 'completed'),
        ofActivePatients(appointments.patientId)
      ),
      orderBy: [desc(appointments.date)],
      limit: 10,
      with: { patient: true },
    })

    const followups = completedApps.map((a) => ({
      id: a.patient.id,
      name: a.patient.name,
      phone: a.patient.phone,
      profileImage: a.patient.profileImage,
      type: 'followup',
      date: a.date,
      appointmentId: a.id,
    }))

    return c.json({ success: true, data: { birthdays: upcomingBirthdays, followups } })
  } catch (error) {
    logError(error, { route: 'dashboard.alerts', userId: user.id })
    return c.json({ error: 'Failed to fetch alerts', code: 'ALERTS_FAILED' }, 500)
  }
})

export { dashboardApp }

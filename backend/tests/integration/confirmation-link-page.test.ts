/**
 * The confirmation link, the page behind it and the day's lists name the doctor and the reader — real
 * stack (Task 8.9: P2-03, P2-06, P2-25).
 *
 * A doctor made by "Add specialist" is a `doctors` row with a `specialistId` and NO `userId`. The
 * confirmation text said "with your doctor" for him, the page behind its link had nothing to say but
 * the date, and both lenses of the day's list left the doctor off. Now all four name him. The page is
 * reachable without signing in (the token in the SMS is the only credential), so what it may say is
 * pinned here, field for field: first names, the doctor, the date, nothing else.
 *
 * Real app, real routes, a real administrator's session, real Postgres; only the SMS gateway and
 * Google Calendar are replaced.
 *
 * ── Safety ── commits rows; local Postgres only. Every row is made with an `IT …` name and removed in
 * afterAll (a leaked one is swept by any later committed-fixture file that calls `sweepLeakedFixtures`, and
 * shows in the residue check).
 *
 * ── Inert to the real scheduler ── The owner's backend may be running (real texts, node-cron) while this
 * file is, and a run that died before `afterAll` would leave these rows behind. So: the numbers are two
 * fixed fake ones; the two visits the texts are sent for are 400 days away, beyond any reminder stage
 * (a stage is at most 720 hours before a visit) and so beyond the node-cron tick for more than a year; the
 * third visit is "now", for the day's lists, which no stage ever matches and the 05:00 job only marks
 * `no_show` a day later, without a text; and the birthdays are leap days (the birthday text goes to every
 * patient born today). No reminder row is made at all.
 *
 *   cd backend && node scripts/dev-local.mjs vitest run tests/integration/confirmation-link-page.test.ts
 */
import { clinicDayAndTime, SMS_TEMPLATE_REGISTRY } from '@denel/utils'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => [] as Array<{ phone: string; message: string }>)

vi.mock('../../src/lib/sms', () => ({
  sendSMS: vi.fn(async (recipients: Array<{ phone: string; message: string }>) => {
    sent.push(...recipients)
    return { success: true }
  }),
  getHubtelCredentials: vi.fn(async () => null),
}))
vi.mock('../../src/lib/google-calendar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/google-calendar')>()),
  enrichAppointment: vi.fn(async () => null),
  syncAppointmentCreated: vi.fn(async () => null),
  syncAppointmentDeleted: vi.fn(async () => null),
  syncAppointmentUpdated: vi.fn(async () => null),
}))

import type { DB } from '../../src/db'
import { appointments, doctors, patients, specialists } from '../../src/db/schema'
import {
  callAs,
  createLoginUser,
  deleteLoginUsers,
  hasBackendSecrets,
  isLocalDb,
  localDb,
  signInAs,
  type TestApp,
} from './_session'

const skip = !(isLocalDb && hasBackendSecrets)
const APP_BOOT_TIMEOUT_MS = 180_000
const db = localDb() as DB
const STAMP = Date.now()
const ADULT_PHONE = '0240000071'
const GUARDIAN_PHONE = '0200000072'
const PORTAL = 'https://portal.example.test'
const ADULT_NAME = `IT Ama Quaye ${STAMP}`
const CHILD_NAME = `IT Kojo Boateng ${STAMP}`
/** The two visits a text is sent for: beyond every reminder stage (see the header). */
const FAR_AWAY_DAYS = 400

/** What the specialist is called, and so what the doctor is called ("Dr. …"). */
const DOCTOR = `Mathias Elorm ${STAMP}`

let app: TestApp
let cookie = ''
let adminId = ''
let specialistId = ''
let doctorId = ''
const patientIds: string[] = []
let adultId = ''
let childId = ''
let adultAppointmentId = ''
let childAppointmentId = ''
let todayAppointmentId = ''
let ipCounter = 0

const send = (method: string, path: string, body?: unknown) =>
  callAs(app, 'portal', cookie, method, path, body)
const lastTo = (phone: string) => [...sent].reverse().find((s) => s.phone === phone)?.message ?? ''

async function tokenOf(appointmentId: string): Promise<string> {
  const [row] = await db
    .select({ token: appointments.confirmationToken })
    .from(appointments)
    .where(eq(appointments.id, appointmentId))
  return row.token as string
}

/**
 * What the confirmation text must say for one visit, built from the template STORED for the key (which is
 * what the route reads) and from values written out here, never from the route's own code. The route has
 * to fill every detail the stored template asks for, whatever its wording (the old tokens or the new),
 * so this holds before and after migration 0244. The exact sentences, for the shipped wording, are pinned
 * by the DB-free tests.
 */
async function expectedConfirmationText(
  appointmentId: string,
  reader: {
    patientName: string
    recipientName: string
    recipientFirstName: string
    forPatient: string
  }
): Promise<string> {
  const { clinicNameForSms, renderSms, resolveSmsTemplate } = await import(
    '../../src/lib/sms-templates'
  )
  const stored = await resolveSmsTemplate(
    db,
    'appointment:confirm_link',
    SMS_TEMPLATE_REGISTRY['appointment:confirm_link'].defaultText
  )
  const [visit] = await db
    .select({ date: appointments.date })
    .from(appointments)
    .where(eq(appointments.id, appointmentId))
  return renderSms(stored, {
    patientName: reader.patientName,
    name: reader.patientName,
    recipientName: reader.recipientName,
    recipientFirstName: reader.recipientFirstName,
    forPatient: reader.forPatient,
    clinicName: await clinicNameForSms(),
    ...clinicDayAndTime(visit.date),
    doctor: `Dr. ${DOCTOR}`,
    url: `${PORTAL}/c/${await tokenOf(appointmentId)}`,
  })
}

/** The page's own request: no session, a distinct client address per call. */
async function publicLookup(token: string) {
  const n = ipCounter++
  const res = await app.request(`/api/appointment-workflow/public/confirm/${token}`, {
    headers: { 'cf-connecting-ip': `10.79.${Math.floor(n / 250)}.${(n % 250) + 1}` },
  })
  return { status: res.status, text: await res.text() }
}

/** The day the lenses are asked about, written as `dayRange` reads it (the server's calendar day). */
function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

describe.skipIf(skip)(
  'the confirmation link and the day’s lists name the doctor (Task 8.9)',
  () => {
    beforeAll(async () => {
      vi.stubEnv('NODE_ENV', 'development')
      const { validateBackendEnv } = await import('../../src/config/env')
      validateBackendEnv()
      app = (await import('../../src/app')).app as unknown as TestApp

      const email = `admin-${STAMP}@confirm.test`
      adminId = await createLoginUser(db, {
        email,
        name: 'Confirm admin',
        roleId: 'admin',
        baRole: 'admin',
      })
      cookie = await signInAs(app, email, 'portal')

      const [adult] = await db
        .insert(patients)
        .values({
          name: ADULT_NAME,
          dob: new Date('1992-02-29'),
          gender: 'other',
          phone: ADULT_PHONE,
        })
        .returning({ id: patients.id })
      adultId = adult.id
      const [child] = await db
        .insert(patients)
        .values({
          name: CHILD_NAME,
          dob: new Date('2016-02-29'),
          gender: 'male',
          phone: null,
          isChild: true,
          guardianName: 'Mrs. Abena Mensimah',
          guardianPhone: GUARDIAN_PHONE,
        })
        .returning({ id: patients.id })
      childId = child.id
      patientIds.push(adultId, childId)

      // A doctor made the way Add specialist makes one: a specialist, and no login.
      const [spec] = await db
        .insert(specialists)
        .values({ name: DOCTOR, defaultCommissionRate: 0, withholdingTaxRate: 0 })
        .returning({ id: specialists.id })
      specialistId = spec.id
      const [doc] = await db
        .insert(doctors)
        .values({ specialistId, specialty: 'General Dentistry' })
        .returning({ id: doctors.id })
      doctorId = doc.id

      const farAway = new Date(Date.now() + FAR_AWAY_DAYS * 24 * 60 * 60 * 1000)
      const book = async (patientId: string, date: Date) => {
        const [row] = await db
          .insert(appointments)
          .values({ patientId, doctorId, date, status: 'scheduled', type: 'consultation' })
          .returning({ id: appointments.id })
        return row.id
      }
      adultAppointmentId = await book(adultId, farAway)
      childAppointmentId = await book(childId, farAway)
      todayAppointmentId = await book(adultId, new Date())
    }, APP_BOOT_TIMEOUT_MS)

    beforeEach(() => {
      sent.length = 0
      vi.stubEnv('PORTAL_URL', PORTAL)
      vi.stubEnv('PATIENT_PORTAL_URL', 'https://patients.example.test')
    })

    afterAll(async () => {
      vi.unstubAllEnvs()
      if (patientIds.length > 0) {
        await db.delete(appointments).where(inArray(appointments.patientId, patientIds))
      }
      if (doctorId) await db.delete(doctors).where(eq(doctors.id, doctorId))
      if (specialistId) await db.delete(specialists).where(eq(specialists.id, specialistId))
      if (patientIds.length > 0) await db.delete(patients).where(inArray(patients.id, patientIds))
      await deleteLoginUsers(db, [adminId].filter(Boolean))
    })

    it('the text names the doctor; the public GET returns doctorName, greetingName and, for a child, aboutName', async () => {
      // An adult: the text names the specialist-made doctor, and the page names the same doctor and the reader.
      const adultSend = await send(
        'POST',
        `/api/appointment-workflow/${adultAppointmentId}/send-confirmation`
      )
      expect(adultSend.status, JSON.stringify(adultSend.json)).toBe(200)
      const adultText = lastTo(ADULT_PHONE)
      // Whatever wording is stored for the text, the route filled every detail it asks for: the
      // specialist-made doctor, the link, the clinic and the visit, with the reader named as herself.
      expect(adultText).toBe(
        await expectedConfirmationText(adultAppointmentId, {
          patientName: ADULT_NAME,
          recipientName: ADULT_NAME,
          recipientFirstName: 'IT',
          forPatient: '',
        })
      )
      expect(adultText).not.toMatch(/\{[^}]*\}/)
      expect(adultText).not.toContain('your doctor')

      const adultPage = await publicLookup(await tokenOf(adultAppointmentId))
      expect(adultPage.status).toBe(200)
      expect(JSON.parse(adultPage.text).data).toMatchObject({
        doctorName: `Dr. ${DOCTOR}`,
        greetingName: 'IT',
        aboutName: null,
        alreadyActed: false,
        currentResponse: null,
      })

      // A child: the text goes to the guardian and is addressed to her, and the page greets her by
      // first name and says whose appointment it is by the child's first name.
      const childSend = await send(
        'POST',
        `/api/appointment-workflow/${childAppointmentId}/send-confirmation`
      )
      expect(childSend.status, JSON.stringify(childSend.json)).toBe(200)
      const childText = lastTo(GUARDIAN_PHONE)
      expect(childText).toBe(
        await expectedConfirmationText(childAppointmentId, {
          patientName: CHILD_NAME,
          recipientName: 'Mrs. Abena Mensimah',
          recipientFirstName: 'Abena',
          forPatient: ' for IT',
        })
      )
      expect(childText).not.toMatch(/\{[^}]*\}/)
      expect(childText).not.toContain('your doctor')

      const childPage = await publicLookup(await tokenOf(childAppointmentId))
      expect(childPage.status).toBe(200)
      expect(JSON.parse(childPage.text).data).toMatchObject({
        doctorName: `Dr. ${DOCTOR}`,
        greetingName: 'Abena',
        aboutName: 'IT',
      })
    })

    it('the public GET returns exactly these fields and no surname, phone or ID', async () => {
      await send('POST', `/api/appointment-workflow/${childAppointmentId}/send-confirmation`)
      const page = await publicLookup(await tokenOf(childAppointmentId))

      expect(page.status).toBe(200)
      const body = JSON.parse(page.text) as { success: boolean; data: Record<string, unknown> }
      expect(Object.keys(body.data).sort()).toEqual(
        [
          'aboutName',
          'alreadyActed',
          'currentResponse',
          'date',
          'doctorName',
          'greetingName',
        ].sort()
      )
      expect(Object.keys(body).sort()).toEqual(['data', 'success'])
      // Nothing of the patient or the guardian beyond a first name, and no identifier of any row.
      for (const secret of [
        'Boateng',
        'Mensimah',
        GUARDIAN_PHONE,
        ADULT_PHONE,
        String(STAMP),
        childId,
        adultId,
        doctorId,
        specialistId,
        childAppointmentId,
      ]) {
        // The doctor's name carries the stamp; it is the one name allowed, whole.
        const text = page.text.replace(`Dr. ${DOCTOR}`, '')
        expect(text, secret).not.toContain(secret)
      }
    })

    // Task 8.18 (P2-89): once the link can no longer act (the visit is over, cancelled, begun or past) the
    // page has nothing to confirm, so it names no one: the three names are null and nothing else changes.
    it('the same link names the people while the visit is to come, and no one once it is over', async () => {
      await send('POST', `/api/appointment-workflow/${childAppointmentId}/send-confirmation`)
      const token = await tokenOf(childAppointmentId)

      const live = JSON.parse((await publicLookup(token)).text).data as Record<string, unknown>
      expect(live).toMatchObject({
        alreadyActed: false,
        greetingName: 'Abena',
        aboutName: 'IT',
        doctorName: `Dr. ${DOCTOR}`,
      })

      await db
        .update(appointments)
        .set({ status: 'completed' })
        .where(eq(appointments.id, childAppointmentId))
      try {
        const page = await publicLookup(token)
        expect(page.status).toBe(200)
        const spent = JSON.parse(page.text).data as Record<string, unknown>
        expect(spent).toMatchObject({
          alreadyActed: true,
          greetingName: null,
          aboutName: null,
          doctorName: null,
        })
        // The same keys, the same date: only the three names changed.
        expect(Object.keys(spent).sort()).toEqual(Object.keys(live).sort())
        expect(spent.date).toBe(live.date)
        expect(spent.currentResponse).toBe(live.currentResponse)
      } finally {
        await db
          .update(appointments)
          .set({ status: 'scheduled' })
          .where(eq(appointments.id, childAppointmentId))
      }
    })

    it('a spent link names no one, whoever the visit was for and however it ended', async () => {
      const day = 24 * 60 * 60 * 1000
      const farAway = new Date(Date.now() + FAR_AWAY_DAYS * day)
      const spent: Array<[string, string, Partial<typeof appointments.$inferInsert>]> = [
        ['an adult’s completed visit', adultId, { status: 'completed' }],
        ['a child’s cancelled visit', childId, { status: 'cancelled' }],
        ['a visit whose patient is in the chair', adultId, { status: 'in_chair' }],
        ['a visit whose day has passed', childId, { date: new Date(Date.now() - 2 * day) }],
      ]

      for (const [label, patientId, over] of spent) {
        const token = `tok-spent-${STAMP}-${Math.random().toString(36).slice(2, 10)}`
        await db.insert(appointments).values({
          patientId,
          doctorId,
          date: farAway,
          status: 'scheduled',
          type: 'consultation',
          confirmationToken: token,
          ...over,
        })

        const page = await publicLookup(token)

        expect(page.status, label).toBe(200)
        const body = JSON.parse(page.text) as { success: boolean; data: Record<string, unknown> }
        expect(Object.keys(body.data).sort(), label).toEqual(
          [
            'aboutName',
            'alreadyActed',
            'currentResponse',
            'date',
            'doctorName',
            'greetingName',
          ].sort()
        )
        expect(body.data, label).toMatchObject({
          alreadyActed: true,
          greetingName: null,
          aboutName: null,
          doctorName: null,
        })
        // No name of the patient, the guardian or the doctor is anywhere in the answer.
        for (const name of [
          'Ama',
          'Quaye',
          'Abena',
          'Mensimah',
          'Kojo',
          'Boateng',
          DOCTOR,
          'Dr.',
        ]) {
          expect(page.text, `${label}: ${name}`).not.toContain(name)
        }
      }
    })

    it('both worklist lenses name a doctor made by Add specialist', async () => {
      const day = localDay(new Date())

      for (const lens of ['doctor', 'reception']) {
        const res = await send('GET', `/api/worklist/${lens}?date=${day}`)
        expect(res.status, `${lens}: ${JSON.stringify(res.json)}`).toBe(200)
        const visits = (res.json?.data as { visits: Array<Record<string, unknown>> }).visits
        const visit = visits.find((v) => v.appointmentId === todayAppointmentId)
        expect(visit, lens).toBeDefined()
        expect(visit?.doctorName, lens).toBe(`Dr. ${DOCTOR}`)
      }
    })

    it('an unknown link is a 404 with nothing in it', async () => {
      const page = await publicLookup(crypto.randomUUID())

      expect(page.status).toBe(404)
      expect(JSON.parse(page.text)).toEqual({ error: 'Link not found or expired' })
    })
  }
)

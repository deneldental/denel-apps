/**
 * HTTP-level tests for /api/reminder-templates routes.
 *
 * Pins the fix for finding H6
 * (project-docs/patient-records-and-scheduling-audit.md): POST/PATCH/DELETE
 * used a hand-rolled `roleId === ROLES.ADMIN` check instead of
 * checkPermission(), so a custom role granted `messaging:update` elsewhere in
 * the app (e.g. receptionist, via `bundle_messaging_full`) was silently
 * blocked here too — the same family of bug as C6. They now gate on
 * `messaging:create`/`:update`/`:delete`. GET's own admin/non-admin
 * data-filtering behaviour (via `isAdmin()`, not an access gate) is
 * unchanged and still covered here.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HonoEnv } from '../../src/lib/types'

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; name: string; roleId: string; role: string } | null,
  /** The stored template the PATCH reads; null = no such template. */
  template: null as { key: string | null; messageTemplate: string } | null,
  /** Whether a reminder stage (appointment_type_reminders) uses it. */
  usedByStage: false,
  /** Every `.set(…)` the route sent to an UPDATE. */
  updates: [] as Array<Record<string, unknown>>,
  /** Every row the route sent to an INSERT. */
  inserts: [] as Array<Record<string, unknown>>,
  /** How many SELECTs the route ran. */
  reads: 0,
  /** What the PATCH's and the DELETE's transaction did, in order (audit 2, L2-12(b)). */
  events: [] as string[],
  /** How many DELETEs the route sent. */
  deletes: 0,
  /** The WHERE of every read of the stages, as SQL: the check must not look at isActive. */
  stageConditions: [] as Array<{ sql: string; params: unknown[] }>,
}))

vi.mock('../../src/config/env', () => ({
  env: {
    DATABASE_URL: 'postgresql://localhost:5432/test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters-!!',
    BETTER_AUTH_URL: 'http://localhost:3000',
  },
  validateBackendEnv: vi.fn(),
}))
vi.mock('../../src/db', () => ({ getDb: vi.fn(() => fakeDb()) }))
vi.mock('../../src/lib/rbac')
vi.mock('../../src/rbac/middleware/verifySession', () => ({
  verifySession:
    () =>
    async (
      c: { set: (key: string, value: unknown) => void; json: (b: unknown, s: number) => Response },
      next: () => Promise<void>
    ) => {
      if (!state.user) return c.json({ error: 'Not authenticated' }, 401)
      c.set('user', state.user)
      await next()
    },
}))

import { appointmentTypeReminders, reminderTemplates } from '../../src/db/schema'
import { checkPermission, isAdmin } from '../../src/lib/rbac'
import { reminderTemplatesApp } from '../../src/routes/reminder-templates'

const mockIsAdmin = vi.mocked(isAdmin)
const mockCheckPermission = vi.mocked(checkPermission)

/**
 * Reads answer from `state` by table: the template row, and whether a stage uses it. An UPDATE
 * records its `.set(…)` and returns a row; any other call fails, as the old `{}` double did. The
 * PATCH runs in a transaction (the template's row is locked before the stage check, L2-12(b)), and
 * `events` records what it did in order.
 */
function fakeDb(): Record<string, unknown> {
  const db = {
    select: () => {
      let name = ''
      return {
        from: (table: unknown) => {
          name = table === reminderTemplates ? 'reminder_templates' : 'appointment_type_reminders'
          return {
            // (counted below, when the read is awaited)
            where: (condition: SQL) => {
              if (table === appointmentTypeReminders) {
                state.stageConditions.push(new PgDialect().sqlToQuery(condition))
              }
              return {
                limit: () => {
                  const read = async () => {
                    state.reads += 1
                    state.events.push(`read ${name}`)
                    if (table === reminderTemplates) return state.template ? [state.template] : []
                    if (table === appointmentTypeReminders)
                      return state.usedByStage ? [{ id: 'st-1' }] : []
                    throw new Error('unexpected table')
                  }
                  const b = {
                    for: (mode: string) => {
                      state.events.push(`lock ${name} ${mode}`)
                      return b
                    },
                    // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
                    then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
                      return read().then(resolve, reject)
                    },
                  }
                  return b
                },
              }
            },
          }
        },
      }
    },
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        state.inserts.push(values)
        return { returning: async () => [{ id: 'tpl-new', ...values }] }
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.updates.push(values)
        state.events.push('update')
        return { where: () => ({ returning: async () => [{ id: 'tpl-1', ...values }] }) }
      },
    }),
    delete: () => ({
      where: async () => {
        state.deletes += 1
        state.events.push('delete')
      },
    }),
    transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      state.events.push('begin')
      try {
        const result = await work(db)
        state.events.push('commit')
        return result
      } catch (err) {
        state.events.push('rollback')
        throw err
      }
    },
  }
  return db
}

function makeApp() {
  const app = new Hono<HonoEnv>()
  app.route('/api/reminder-templates', reminderTemplatesApp)
  return app
}

const receptionist = {
  id: 'u-recep',
  email: 'recep@deneldental.com',
  name: 'Front Desk',
  roleId: 'receptionist',
  role: 'user',
}

afterEach(() => {
  vi.clearAllMocks()
  state.user = null
  state.template = null
  state.usedByStage = false
  state.updates = []
  state.inserts = []
  state.reads = 0
  state.events = []
  state.deletes = 0
  state.stageConditions = []
})

describe('GET /api/reminder-templates', () => {
  it('returns 401 when unauthenticated', async () => {
    const res = await makeApp().request('/api/reminder-templates')
    expect(res.status).toBe(401)
  })

  it('still resolves for a non-admin (data-filtering, not an access gate)', async () => {
    state.user = receptionist
    mockIsAdmin.mockResolvedValue(false)
    const res = await makeApp().request('/api/reminder-templates')
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })
})

describe.each([
  ['POST', '/api/reminder-templates', 'create'],
  ['PATCH', '/api/reminder-templates/tpl-1', 'update'],
  ['DELETE', '/api/reminder-templates/tpl-1', 'delete'],
])('%s %s — permission gate [H6]', (method, path, action) => {
  it('returns 401 when unauthenticated', async () => {
    const res = await makeApp().request(path, { method })
    expect(res.status).toBe(401)
  })

  it(`returns 403 when the caller lacks messaging:${action} (even a receptionist, not just non-admin)`, async () => {
    state.user = receptionist
    mockCheckPermission.mockResolvedValue(false)
    const res = await makeApp().request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'DELETE' ? undefined : JSON.stringify({ name: 'x', messageTemplate: 'y' }),
    })
    expect(res.status).toBe(403)
  })

  it(`does not short-circuit to 401/403 once checkPermission allows messaging:${action}`, async () => {
    state.user = receptionist
    mockCheckPermission.mockResolvedValue(true)
    const res = await makeApp().request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: method === 'DELETE' ? undefined : JSON.stringify({ name: 'x', messageTemplate: 'y' }),
    })
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })
})

// Walk P1-12 / P1-13 / P1-33 (Task 4.4, fix round 1): a placeholder a template's sender cannot fill
// reaches the patient as typed, braces and all. The screens check it, but PATCH is the one write
// path for every screen, so it refuses the text there: what the key's own sender cannot fill, and,
// when a reminder stage uses the template, what a reminder cannot fill (the free-form set only).
describe('PATCH /api/reminder-templates/:id — placeholders the senders cannot fill', () => {
  const patch = (body: Record<string, unknown>) =>
    makeApp().request('/api/reminder-templates/tpl-1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  function signedIn() {
    state.user = receptionist
    mockCheckPermission.mockResolvedValue(true)
  }

  const SCHEDULED = 'Dear {patientName}, your appointment has been scheduled for {date} at {time}.'
  const CONFIRM_LINK =
    'Hi {name}, reminder: appointment at {ClinicName} on {date} at {time} with {doctor}. Confirm or cancel: {url}'

  it('a keyed template with {Doctor} is refused with a sentence that names it', async () => {
    signedIn()
    state.template = { key: 'appointment:scheduled', messageTemplate: SCHEDULED }
    const res = await patch({ messageTemplate: 'Dear {patientName}, see {Doctor} on {date}.' })

    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toBe(
      'This message cannot fill {Doctor}, so the patient would see {Doctor} typed out as it is; remove it, or use only the details this message can fill.'
    )
    expect(state.updates).toEqual([])
  })

  // Batch B1, 3-2: `{{firstName}}` passed every check — the reader looked at the inner pair — and
  // reached the patient as `{Ama}`. It is ONE unsupported group, named as typed.
  it('a double-brace placeholder on a template a stage uses is refused, named as typed (3-2)', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}, see you on {date}.' }
    state.usedByStage = true
    const res = await patch({ messageTemplate: 'Hi {{firstName}}, see you on {{date}}.' })

    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toBe(
      'A reminder stage (active or not) uses this template, and a reminder fills only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}, so the patient would see {{firstName}} and {{date}} typed out as they are — remove them, or choose another template for that stage in Scheduling → Reminders.'
    )
    expect(state.updates).toEqual([])
  })

  it('{{patientName}} and { patientName } in a keyed template are refused too (3-2)', async () => {
    signedIn()
    state.template = { key: 'appointment:scheduled', messageTemplate: SCHEDULED }
    for (const [typed, shown] of [
      ['Dear {{patientName}}, see you {date}.', '{{patientName}}'],
      ['Dear { patientName }, see you {date}.', '{ patientName }'],
      ['Dear {{{patientName}}}, see you {date}.', '{{{patientName}}}'],
    ]) {
      const res = await patch({ messageTemplate: typed })
      expect(res.status, typed).toBe(400)
      expect(((await res.json()) as { error: string }).error, typed).toBe(
        `This message cannot fill ${shown}, so the patient would see ${shown} typed out as it is; remove it, or use only the details this message can fill.`
      )
    }
    expect(state.updates).toEqual([])
  })

  it('a free-form template used by a reminder stage is refused for {url}', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}, see you on {date}.' }
    state.usedByStage = true
    const res = await patch({ messageTemplate: 'Hi {firstName}, confirm here: {url}' })

    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toBe(
      'A reminder stage (active or not) uses this template, and a reminder fills only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}, so the patient would see {url} typed out as it is — remove it, or choose another template for that stage in Scheduling → Reminders.'
    )
    expect(state.updates).toEqual([])
  })

  it('a keyed template used by a stage is refused for what either sender cannot fill, once each', async () => {
    signedIn()
    state.template = { key: 'appointment:scheduled', messageTemplate: SCHEDULED }
    state.usedByStage = true
    const res = await patch({ messageTemplate: '{Doctor} {url} {Doctor} {patientName} {date}' })

    expect(res.status).toBe(400)
    const { error } = (await res.json()) as { error: string }
    expect(error).toMatch(
      /^A reminder stage \(active or not\) uses this template, .*, so the patient would see \{Doctor\} and \{url\} typed out as they are — remove them, or choose another template/
    )
    expect(state.updates).toEqual([])
  })

  it('a keyed text a stage uses is not answered "remove {url}": its own sender needs it (M1)', async () => {
    // The walk's 24-hour stage uses the confirmation-link text; that text's own sender (the
    // "Send confirmation" button) fills {name}, {doctor} and {url}, so removing them would break it.
    signedIn()
    state.template = { key: 'appointment:confirm_link', messageTemplate: CONFIRM_LINK }
    state.usedByStage = true
    let res = await patch({ messageTemplate: 'Hi {name}, see {doctor} on {date}: {url}' })
    expect(res.status).toBe(400)
    let { error } = (await res.json()) as { error: string }
    expect(error).toBe(
      'A reminder stage (active or not) uses this template, and a reminder fills only {firstName}, {patientName}, {clinicName}, {date}, {time}, {recipientName}, {recipientFirstName} and {forPatient}, so the patient would see {name}, {doctor} and {url} typed out as they are — choose another template for that stage in Scheduling → Reminders.'
    )

    // What no sender fills is still to be removed.
    res = await patch({ messageTemplate: 'Hi {name}, you owe {Balance}: {url}' })
    expect(res.status).toBe(400)
    ;({ error } = (await res.json()) as { error: string })
    expect(error).toMatch(
      /— choose another template for that stage in Scheduling → Reminders, and remove \{Balance\}\.$/
    )
    expect(state.updates).toEqual([])
  })

  it('a text over 1000 characters is refused before it is read or parsed (I1)', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    state.usedByStage = true
    // About 1 MB of distinct placeholders: the shape that used to block the server for minutes.
    const huge = Array.from({ length: 130_000 }, (_, i) => `{a${i}}`).join('')
    const started = performance.now()
    const res = await patch({ messageTemplate: huge })
    expect(performance.now() - started).toBeLessThan(1000)

    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe(
      'The message is too long: at most 1000 characters.'
    )
    expect(state.reads).toBe(0)
    expect(state.updates).toEqual([])
    // 1000 characters is still accepted.
    expect((await patch({ messageTemplate: 'x'.repeat(1000) })).status).toBe(200)
  })

  it('POST refuses a text over 1000 characters too, and writes nothing', async () => {
    signedIn()
    const post = (messageTemplate: string) =>
      makeApp().request('/api/reminder-templates', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Long one', messageTemplate }),
      })
    const res = await post('x'.repeat(1001))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe(
      'The message is too long: at most 1000 characters.'
    )
    expect(state.inserts).toEqual([])
    expect((await post('x'.repeat(1000))).status).toBe(201)
    expect(state.inserts).toHaveLength(1)
  })

  it('a free-form template used by no stage accepts {doctor}', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Happy holidays {firstName}!' }
    const res = await patch({ messageTemplate: 'Happy holidays {firstName}, from Dr {doctor}!' })

    expect(res.status).toBe(200)
    expect(state.updates).toEqual([
      expect.objectContaining({ messageTemplate: 'Happy holidays {firstName}, from Dr {doctor}!' }),
    ])
  })

  it('{Patientname} (capitals) is accepted for a free-form template a stage uses', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    state.usedByStage = true
    const res = await patch({
      messageTemplate: 'Hi {Patientname}, see you at {TIME} on {appointmentDate}.',
    })

    expect(res.status).toBe(200)
    expect(state.updates).toHaveLength(1)
  })

  it("the stored text sent back unchanged, with a new name, is accepted even when it can't be filled", async () => {
    // The walk's 24-hour stage points at the confirmation-link text: renaming it must still work.
    signedIn()
    state.template = { key: 'appointment:confirm_link', messageTemplate: CONFIRM_LINK }
    state.usedByStage = true
    const res = await patch({
      name: 'Confirmation link (manual)',
      messageTemplate: `  ${CONFIRM_LINK} `,
    })

    expect(res.status).toBe(200)
    expect(state.updates).toEqual([
      expect.objectContaining({
        name: 'Confirmation link (manual)',
        messageTemplate: CONFIRM_LINK,
      }),
    ])
  })

  it('a name-only or an isActive-only edit is accepted without reading the text', async () => {
    signedIn()
    state.template = { key: 'appointment:confirm_link', messageTemplate: CONFIRM_LINK }
    state.usedByStage = true
    expect((await patch({ name: 'Renamed' })).status).toBe(200)
    expect((await patch({ isActive: false })).status).toBe(200)
    expect(state.updates).toEqual([
      expect.objectContaining({ name: 'Renamed' }),
      expect.objectContaining({ isActive: false }),
    ])
  })

  it('a missing template is still a 404', async () => {
    signedIn()
    const res = await patch({ messageTemplate: 'Hi {firstName}' })
    expect(res.status).toBe(404)
    expect(state.updates).toEqual([])
  })

  // Audit 2, L2-12(b): "does a stage use this template?" was asked in one statement and the new text
  // written in another, and the stage save validated in a third, so a stage bound to the template
  // in between ended up on a text it cannot fill. The template's row is locked first, in one
  // transaction with the stage check and the write; the stage save locks the same row before it
  // checks the text (tests/routes/appointment-type-reminders-save.test.ts).
  describe('the template is locked before the stage check, in one transaction', () => {
    it('locks the row, reads it, asks about the stages, then writes — and commits', async () => {
      signedIn()
      state.template = { key: null, messageTemplate: 'Hi {firstName}' }
      state.usedByStage = true
      const res = await patch({ messageTemplate: 'Hi {firstName}, see you on {date}.' })

      expect(res.status).toBe(200)
      expect(state.events).toEqual([
        'begin',
        'lock reminder_templates update',
        'read reminder_templates',
        'read appointment_type_reminders',
        'update',
        'commit',
      ])
    })

    it('a refused text is refused under the lock, and nothing is written', async () => {
      signedIn()
      state.template = { key: null, messageTemplate: 'Hi {firstName}' }
      state.usedByStage = true
      const res = await patch({ messageTemplate: 'Hi {firstName}, confirm here: {url}' })

      expect(res.status).toBe(400)
      expect(state.events).toEqual([
        'begin',
        'lock reminder_templates update',
        'read reminder_templates',
        'read appointment_type_reminders',
        'commit',
      ])
      expect(state.updates).toEqual([])
    })

    it('a missing template is found under the lock too', async () => {
      signedIn()
      const res = await patch({ messageTemplate: 'Hi {firstName}' })
      expect(res.status).toBe(404)
      expect(state.events.slice(0, 3)).toEqual([
        'begin',
        'lock reminder_templates update',
        'read reminder_templates',
      ])
    })

    it('an edit that does not touch the text takes no text lock and asks nothing about stages', async () => {
      signedIn()
      state.template = { key: 'appointment:confirm_link', messageTemplate: CONFIRM_LINK }
      state.usedByStage = true
      expect((await patch({ name: 'Renamed' })).status).toBe(200)
      expect(state.events).toEqual(['begin', 'update', 'commit'])
    })
  })
})

// Batch B2 phase 2, UX-17: a stage's reference to its template has no ON DELETE rule, so deleting a
// template a stage uses was refused by the database and reached the screen as "Failed to delete
// template" (a 500 that says nothing). The route now says why, as a 409 with a code, and it asks
// under the same row lock the PATCH and the stage save take, so a stage saved at the same moment
// cannot slip in between the question and the delete.
describe('DELETE /api/reminder-templates/:id — a template a reminder stage uses (UX-17)', () => {
  const remove = () => makeApp().request('/api/reminder-templates/tpl-1', { method: 'DELETE' })
  const IN_USE =
    'A reminder stage uses this template. Choose another template for that stage first.'
  const SYSTEM =
    'This is a system template used by automated messaging. Edit it instead of deleting.'

  function signedIn() {
    state.user = receptionist
    mockCheckPermission.mockResolvedValue(true)
  }

  it('is refused while a stage uses it: 409 TEMPLATE_IN_USE with a sentence, and nothing is deleted', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    state.usedByStage = true
    const res = await remove()

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: IN_USE, code: 'TEMPLATE_IN_USE' })
    expect(state.deletes).toBe(0)
  })

  it('a stage that is switched off still counts: it can be switched back on', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    state.usedByStage = true
    await remove()

    // The only condition on the stages is the template; nothing looks at the on/off switch.
    expect(state.stageConditions).toHaveLength(1)
    expect(state.stageConditions[0].params).toEqual(['tpl-1'])
    expect(state.stageConditions[0].sql).not.toMatch(/isActive/)
  })

  it('is deleted when no stage uses it', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    const res = await remove()

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(state.deletes).toBe(1)
  })

  it('locks the template, asks about the stages under the lock, then deletes, in one transaction', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    await remove()

    expect(state.events).toEqual([
      'begin',
      'lock reminder_templates update',
      'read reminder_templates',
      'read appointment_type_reminders',
      'delete',
      'commit',
    ])
  })

  it('a refusal is made under the lock, and the transaction ends without a delete', async () => {
    signedIn()
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    state.usedByStage = true
    await remove()

    expect(state.events).toEqual([
      'begin',
      'lock reminder_templates update',
      'read reminder_templates',
      'read appointment_type_reminders',
      'commit',
    ])
  })

  it('a system template is still refused with its own sentence, used by a stage or not', async () => {
    signedIn()
    for (const usedByStage of [false, true]) {
      state.usedByStage = usedByStage
      state.template = { key: 'appointment:confirm_link', messageTemplate: 'Hi {name}' }
      const res = await remove()

      expect(res.status, String(usedByStage)).toBe(400)
      expect(await res.json()).toEqual({ error: SYSTEM })
    }
    expect(state.deletes).toBe(0)
  })

  it('a template that does not exist is answered as before: nothing to delete, no stage looked up', async () => {
    signedIn()
    const res = await remove()

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(state.deletes).toBe(0)
    expect(state.events).toEqual([
      'begin',
      'lock reminder_templates update',
      'read reminder_templates',
      'commit',
    ])
  })

  it('without messaging:delete nothing is read and nothing is deleted', async () => {
    state.user = receptionist
    mockCheckPermission.mockResolvedValue(false)
    state.template = { key: null, messageTemplate: 'Hi {firstName}' }
    const res = await remove()

    expect(res.status).toBe(403)
    expect(state.events).toEqual([])
    expect(state.deletes).toBe(0)
  })
})

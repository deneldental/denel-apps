/**
 * Task reminders and new-task texts reach only people who are still on the staff (audit sec-8).
 *
 * `lib/cron/jobs/task-reminders.ts` selected every pending recurring assignment with no look at the
 * staff record, and `lib/task-notify.ts` texted `staff.phone` and pushed to the user of whoever an
 * assignment named: a deactivated, deleted or offboarded person kept getting "Reminder: <task>" every
 * day, by real text message (which also costs credit). Both read only an active, undeleted staff
 * record now. A task a login assigned to itself (no staff record named) is still reminded; the
 * login's own suspension is the push sender's rule (lib/push.ts).
 *
 * The queries run against a fake that returns canned rows and remembers the `where` it was given,
 * so the condition itself is rendered to SQL and read.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/config/env', () => ({
  env: { DATABASE_URL: 'postgresql://unit@127.0.0.1:9/u' },
}))
vi.mock('../../src/lib/logger', () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))

const dbState = vi.hoisted(() => ({
  db: null as unknown,
}))
vi.mock('../../src/db', () => ({ getDb: () => dbState.db }))
vi.mock('../../src/lib/sms', () => ({ sendSMS: vi.fn(async () => ({ success: true })) }))
vi.mock('../../src/lib/push', () => ({ sendPushToUsers: vi.fn(async () => ({})) }))
vi.mock('../../src/lib/sms-templates', () => ({
  resolveSmsTemplate: vi.fn(async (_db: unknown, _key: string, fallback: string) => fallback),
  renderSms: (_template: string, values: { title: string }) => `Reminder: ${values.title}`,
}))

import { runTaskReminders } from '../../src/lib/cron/jobs/task-reminders'
import { sendPushToUsers } from '../../src/lib/push'
import { sendSMS } from '../../src/lib/sms'
import { notifyTaskAssignees } from '../../src/lib/task-notify'

const render = (condition: unknown) => new PgDialect().sqlToQuery(condition as never)

/** A drizzle query builder that remembers its `where` and resolves to canned rows. */
function builder(rows: unknown[], seen: unknown[]) {
  const b = {
    from: () => b,
    innerJoin: () => b,
    leftJoin: () => b,
    where: (condition: unknown) => {
      seen.push(condition)
      return b
    },
    // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
    then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
      return Promise.resolve(rows).then(resolve, reject)
    },
  }
  return b
}

const ctx = () => ({
  jobId: 'task-reminders',
  firedAt: new Date(),
  source: 'manual' as const,
  log: vi.fn(),
})

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(() => {
  dbState.db = null
})

describe('the daily task reminder job', () => {
  const ROW = {
    id: 'assign-1',
    staffId: 'staff-1',
    userId: null,
    lastReminderAt: null,
    taskId: 'task-1',
    title: 'Wipe the chairs',
    dueAt: null,
    repeat: 'daily',
  }

  it('asks only for assignees whose staff record is active and not deleted', async () => {
    const seen: unknown[] = []
    dbState.db = { select: () => builder([], seen) }

    await runTaskReminders(ctx() as never)

    expect(seen).toHaveLength(1)
    const { sql, params } = render(seen[0])
    expect(sql).toMatch(/"staff"\."status" = \$\d+/)
    expect(params).toContain('active')
    expect(sql).toMatch(/"staff"\."deletedAt" is null/)
  })

  it('still reminds a task a login assigned to itself: it names no staff record', async () => {
    const seen: unknown[] = []
    dbState.db = { select: () => builder([], seen) }

    await runTaskReminders(ctx() as never)

    const { sql } = render(seen[0])
    expect(sql).toMatch(/"task_assignments"\."staffId" is null/)
  })

  it('keeps the rest of its rule: pending, repeating assignments only', async () => {
    const seen: unknown[] = []
    dbState.db = { select: () => builder([], seen) }

    await runTaskReminders(ctx() as never)

    const { sql, params } = render(seen[0])
    expect(sql).toMatch(/"task_assignments"\."status" = \$\d+/)
    expect(params).toContain('pending')
    expect(sql).toMatch(/"tasks"\."repeat" <> \$\d+/)
    expect(params).toContain('none')
  })

  it('control: a due assignment is handed to the notifier with its task', async () => {
    const seen: unknown[] = []
    dbState.db = {
      select: () => builder([ROW], seen),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    }

    const result = await runTaskReminders(ctx() as never)

    expect(result.summary).toBe('reminded 1 assignment(s) on 1 task(s)')
  })
})

describe('the new-task and reminder notifier', () => {
  /** A staff lookup by id, then one by login: the two reads notifyTaskAssignees makes. */
  function notifyDb(byId: unknown[], byUser: unknown[], seen: unknown[]) {
    const queue = [byId, byUser]
    return {
      select: () => builder(queue.shift() ?? [], seen),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    }
  }
  const TASK = { id: 'task-1', title: 'Wipe the chairs', dueAt: null }

  it('reads only active, undeleted staff records, whether it finds a person by staff record or by login', async () => {
    const seen: unknown[] = []
    dbState.db = notifyDb([], [], seen)

    await notifyTaskAssignees(
      dbState.db as never,
      TASK,
      [
        { id: 'a1', staffId: 'staff-1', userId: null },
        { id: 'a2', staffId: null, userId: 'user-9' },
      ],
      { reminder: true }
    )

    expect(seen).toHaveLength(2)
    for (const condition of seen) {
      const { sql, params } = render(condition)
      expect(sql).toMatch(/"staff"\."status" = \$\d+/)
      expect(params).toContain('active')
      expect(sql).toMatch(/"staff"\."deletedAt" is null/)
    }
  })

  it('an assignee whose staff record is not active (no row comes back) is texted and pushed nothing', async () => {
    dbState.db = notifyDb([], [], [])

    await notifyTaskAssignees(
      dbState.db as never,
      TASK,
      [{ id: 'a1', staffId: 'staff-1', userId: null }],
      { reminder: true }
    )

    expect(sendSMS).not.toHaveBeenCalled()
    expect(sendPushToUsers).not.toHaveBeenCalled()
  })

  it('control: an active assignee is texted at their phone and pushed at their login', async () => {
    dbState.db = notifyDb([{ id: 'staff-1', userId: 'user-1', phone: '0241234567' }], [], [])

    await notifyTaskAssignees(
      dbState.db as never,
      TASK,
      [{ id: 'a1', staffId: 'staff-1', userId: null }],
      { reminder: true }
    )

    expect(sendSMS).toHaveBeenCalledWith(
      [{ phone: '0241234567', message: 'Reminder: Wipe the chairs' }],
      undefined,
      'task'
    )
    expect(sendPushToUsers).toHaveBeenCalledWith(
      ['user-1'],
      expect.objectContaining({ title: 'Task reminder', body: 'Wipe the chairs' })
    )
  })
})

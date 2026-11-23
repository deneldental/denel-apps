/**
 * Turning an app off for a custom role takes its matrix for that app with it (Task 4.5, review M8).
 *
 * A role's matrix rows for an app replace its bundles there (rbac/engine/BundleResolver.ts). The
 * matrix PUT refuses an app the role does not use, so rows left behind when an app was turned off
 * could not be removed from the screen — and they took effect again, silently replacing the
 * bundles, the day the app was turned back on. `RoleService.setRoleScopes` now deletes the role's
 * matrix rows for every app it no longer uses, in the same transaction as the new scopes.
 *
 * The role's row is locked first, in the same transaction (audit 2, L2-12(a)): PUT
 * /api/roles/:id/permissions takes the same lock and then checks that the role still uses the app it
 * saves rows for, so a matrix save and an app being turned off take turns — whichever comes second
 * sees the other's result — and no rows are left for an app the role no longer uses.
 *
 * The database is faked: every write is recorded and its WHERE read as SQL.
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/rbac/engine/PermissionEngine', () => ({
  PermissionEngine: class {
    invalidateCacheForRole = vi.fn(async () => {})
  },
}))

import { RoleService } from '../../src/services/RoleService'

function fakeDb(role: { id: string; isSystem: boolean } | null, scopesBefore: string[]) {
  const log: Array<{ op: string; table: string; where?: SQL; values?: unknown }> = []
  const writer = (tag: string) => ({
    select: () => {
      let table = ''
      const rows = () => scopesBefore.map((interfaceScope) => ({ interfaceScope }))
      const b = {
        from(t: Parameters<typeof getTableName>[0]) {
          table = getTableName(t)
          return b
        },
        where: () => b,
        // `SELECT … FOR UPDATE`: the lock is recorded where it is taken.
        for(mode: string) {
          log.push({ op: `${tag}:lock-${mode}`, table })
          return b
        },
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for drizzle's awaitable query builder
        then(resolve: (v: unknown[]) => unknown, reject: (e: unknown) => unknown) {
          return Promise.resolve(rows()).then(resolve, reject)
        },
      }
      return b
    },
    delete(t: Parameters<typeof getTableName>[0]) {
      const entry: { op: string; table: string; where?: SQL } = {
        op: `${tag}:delete`,
        table: getTableName(t),
      }
      log.push(entry)
      return {
        where: async (w: SQL) => {
          entry.where = w
        },
      }
    },
    insert(t: Parameters<typeof getTableName>[0]) {
      return {
        values: async (values: unknown) => {
          log.push({ op: `${tag}:insert`, table: getTableName(t), values })
        },
      }
    },
  })
  const db = {
    ...writer('db'),
    query: { roles: { findFirst: async () => role } },
    async transaction<T>(work: (tx: ReturnType<typeof writer>) => Promise<T>): Promise<T> {
      log.push({ op: 'transaction:begin', table: '' })
      const result = await work(writer('tx'))
      log.push({ op: 'transaction:commit', table: '' })
      return result
    },
  }
  return { db, log }
}

const dialect = new PgDialect()

describe('RoleService.setRoleScopes', () => {
  it('deletes the role’s matrix rows for every app it no longer uses, in the same transaction', async () => {
    const { db, log } = fakeDb({ id: 'finance', isSystem: false }, ['portal', 'pwa'])
    const result = await new RoleService(db as never).setRoleScopes('finance', ['portal'])

    expect(result).toEqual({ before: ['portal', 'pwa'], after: ['portal'] })
    expect(log.map((l) => `${l.op}:${l.table}`)).toEqual([
      'transaction:begin:',
      // The role's row first: the matrix save takes the same lock before it checks the app.
      'tx:lock-update:roles',
      'tx:delete:role_scopes',
      'tx:insert:role_scopes',
      'tx:delete:role_permissions',
      'transaction:commit:',
    ])
    const matrixDelete = log.find((l) => l.table === 'role_permissions')
    if (!matrixDelete?.where) throw new Error('no WHERE on the matrix delete')
    const { sql, params } = dialect.sqlToQuery(matrixDelete.where)
    expect(sql).toBe(
      '("role_permissions"."roleId" = $1 and "role_permissions"."scope" not in ($2))'
    )
    expect(params).toEqual(['finance', 'portal'])
  })

  it('locks the role’s row before it reads or writes anything else of the role', async () => {
    const { db, log } = fakeDb({ id: 'finance', isSystem: false }, ['portal', 'pwa'])
    await new RoleService(db as never).setRoleScopes('finance', ['portal'])
    const ops = log.map((l) => `${l.op}:${l.table}`)
    const lock = ops.indexOf('tx:lock-update:roles')
    expect(lock).toBeGreaterThan(ops.indexOf('transaction:begin:'))
    for (const write of [
      'tx:delete:role_scopes',
      'tx:insert:role_scopes',
      'tx:delete:role_permissions',
    ]) {
      expect(ops.indexOf(write), write).toBeGreaterThan(lock)
    }
  })

  it('with no app left, every matrix row of the role goes', async () => {
    const { db, log } = fakeDb({ id: 'finance', isSystem: false }, ['portal'])
    await new RoleService(db as never).setRoleScopes('finance', [])
    const matrixDelete = log.find((l) => l.table === 'role_permissions')
    if (!matrixDelete?.where) throw new Error('no WHERE on the matrix delete')
    const { sql, params } = dialect.sqlToQuery(matrixDelete.where)
    expect(sql).toBe('"role_permissions"."roleId" = $1')
    expect(params).toEqual(['finance'])
  })

  it('a built-in role’s apps cannot change, and nothing is written', async () => {
    const { db, log } = fakeDb({ id: 'receptionist', isSystem: true }, ['portal', 'pwa'])
    await expect(
      new RoleService(db as never).setRoleScopes('receptionist', ['portal'])
    ).rejects.toThrow('System role scopes cannot be modified')
    expect(log).toEqual([])
  })
})

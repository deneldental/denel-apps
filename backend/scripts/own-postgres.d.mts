// Types for own-postgres.mjs, so the TypeScript tests can import it.

export interface OwnPostgres {
  url: string
  source: 'LOCAL_DATABASE_URL' | 'backend/.db-local-url'
}

export interface ResetTarget {
  database: string
  owner: string
  maintenanceUrl: string
}

export function ownPostgres(
  env?: Record<string, string | undefined>,
  file?: string
): OwnPostgres | null
export function describeUrl(url: string): string
export function connectionError(err: unknown): { text: string; notRunning: boolean }
export function waitForOwnPostgres(url: string): Promise<void>
export function resetTarget(url: string): ResetTarget
export function resetOwnPostgres(target: ResetTarget): Promise<void>

/**
 * Task 8.22-B (P2-206) — the one set of cache keys an action that moves a patient's money invalidates.
 *
 * The patient's page draws their money from three places: the ledger query (the Wallet and Outstanding
 * cards, the invoice and transaction tabs), the side pin's summary (Outstanding Balance, Payment Plans)
 * and the plan lists. An action that moves money (a plan created, a payment received, a refund) tells the
 * query client about all of them through `invalidatePatientMoney`, so no card is left reading the figures
 * from before it. This file pins the set, and that the readers use the very keys the set names.
 */
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import {
  invalidatePatientMoney,
  patientMoneyKeys,
} from '@/features/patients/lib/patient-money-keys'
import { queryKeys } from '@/lib/query-keys'
import { readPortalSource, withoutComments } from './_source-scan'

describe('patientMoneyKeys', () => {
  it('names the ledger, the side pin’s summary and the plan lists, in the patient’s own keys', () => {
    expect(patientMoneyKeys('pat-1')).toEqual([
      queryKeys.patients.balance('pat-1'),
      queryKeys.patients.summary('pat-1'),
      queryKeys.paymentPlans.all,
    ])
  })

  it('is per patient: another patient’s ledger and summary are other keys', () => {
    const [balance, summary] = patientMoneyKeys('pat-2')
    expect(balance).toEqual(['patients', 'pat-2', 'balance'])
    expect(summary).toEqual(['patients', 'pat-2', 'summary'])
  })
})

describe('invalidatePatientMoney', () => {
  it('invalidates each key once, by its key', () => {
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()

    invalidatePatientMoney(client, 'pat-1')

    expect(invalidate.mock.calls.map(([filters]) => filters)).toEqual(
      patientMoneyKeys('pat-1').map((queryKey) => ({ queryKey }))
    )
  })

  // Fix round 2 (I-3): the ledger tab's refresh is this helper, and a dialog awaits it before it closes, so it
  // hands back a promise that settles only once every key has finished refetching.
  it('returns a promise that settles only when every key has settled', async () => {
    const client = new QueryClient()
    const releases: Array<() => void> = []
    vi.spyOn(client, 'invalidateQueries').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve)
        })
    )

    let settled = false
    const done = invalidatePatientMoney(client, 'pat-1').then(() => {
      settled = true
    })
    expect(releases).toHaveLength(patientMoneyKeys('pat-1').length)

    for (const release of releases.slice(0, -1)) release()
    await Promise.resolve()
    await Promise.resolve()
    expect(settled).toBe(false)

    releases[releases.length - 1]()
    await done
    expect(settled).toBe(true)
  })

  it('marks what the readers hold as stale, and leaves another patient’s alone', () => {
    const client = new QueryClient()
    const mine = [
      ...patientMoneyKeys('pat-1').slice(0, 2),
      ['payment-plans', 'patient', 'pat-1', 'list'],
    ]
    for (const key of mine) client.setQueryData(key, 1)
    client.setQueryData(queryKeys.patients.balance('pat-2'), 1)

    invalidatePatientMoney(client, 'pat-1')

    for (const key of mine) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
    expect(client.getQueryState(queryKeys.patients.balance('pat-2'))?.isInvalidated).toBe(false)
  })
})

// The set is only worth anything while the readers read through the keys it names.
describe('the readers use the keys the set names', () => {
  const ledgerTab = withoutComments(
    readPortalSource('features/patients/components/patient-ledger-tab.tsx')
  )
  const sidePin = withoutComments(
    readPortalSource('features/patients/components/patient-detail-content.tsx')
  )

  it('the ledger tab reads the ledger by queryKeys.patients.balance(patientId)', () => {
    expect(ledgerTab).toMatch(
      /useApiQuery<PatientLedger>\(\s*queryKeys\.patients\.balance\(patientId\)/
    )
  })

  it('the ledger tab’s plan list lives under the plans’ prefix, which the set invalidates', () => {
    expect(ledgerTab).toContain("['payment-plans', 'patient', patientId, 'list']")
    expect(queryKeys.paymentPlans.all).toEqual(['payment-plans'])
  })

  it('the side pin reads its summary by queryKeys.patients.summary(...), as a query', () => {
    expect(sidePin).toMatch(/useApiQuery<PatientSummary>\(\s*queryKeys\.patients\.summary\(/)
  })
})

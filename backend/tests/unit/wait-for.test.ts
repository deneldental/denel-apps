/**
 * The bounded poll behind the real-database tests that wait for work a request leaves behind
 * (`tests/_wait.ts`, T1 / 6-13). It replaces fixed `setTimeout(300)` pauses, so what must hold is:
 * it returns as soon as the thing happened (no fixed pause), it keeps reading until then, it gives
 * up with a sentence that names what it waited for, and the settled variant is restarted by a late
 * change instead of being fooled by a sleep that happened to be long enough.
 */
import { describe, expect, it } from 'vitest'
import { waitFor, waitForSettled, waitForValue } from '../_wait'

/** A source that reports `1` from the n-th read on (reads are counted from 1). */
function arrivesAtRead(n: number) {
  let reads = 0
  const read = async () => {
    reads++
    return reads >= n ? 1 : 0
  }
  return { read, reads: () => reads }
}

describe('waitForValue / waitFor', () => {
  it('returns on the first read when the thing has already happened (no pause is paid)', async () => {
    const started = Date.now()
    const value = await waitForValue(
      async () => 7,
      (v) => v === 7,
      { intervalMs: 500 }
    )

    expect(value).toBe(7)
    expect(Date.now() - started).toBeLessThan(200)
  })

  it('keeps reading until the thing happens, and returns the value that satisfied it', async () => {
    const source = arrivesAtRead(5)

    const value = await waitForValue(source.read, (v) => v === 1, { intervalMs: 5 })

    expect(value).toBe(1)
    expect(source.reads()).toBe(5)
  })

  it('a thing that arrives after a delay is found well inside the bound', async () => {
    const happenedAt = Date.now() + 120
    await waitFor(() => Date.now() >= happenedAt, { intervalMs: 10, timeoutMs: 2000 })

    expect(Date.now()).toBeGreaterThanOrEqual(happenedAt)
  })

  it('gives up at timeoutMs with a sentence that names what it waited for and the last value', async () => {
    const started = Date.now()

    await expect(
      waitForValue(
        async () => ['a'],
        (rows) => rows.length > 1,
        { timeoutMs: 80, intervalMs: 10, what: 'the second audit row' }
      )
    ).rejects.toThrow(/timed out after 80 ms waiting for the second audit row; last value: \["a"\]/)
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it('waitFor needs the predicate to be true, not merely truthy', async () => {
    await expect(
      waitFor(() => 1 as unknown as boolean, { timeoutMs: 40, intervalMs: 5 })
    ).rejects.toThrow(/timed out after 40 ms/)
  })

  it('a read that throws fails the wait at once with its own error', async () => {
    await expect(
      waitForValue(
        async () => {
          throw new Error('the database went away')
        },
        () => true
      )
    ).rejects.toThrow('the database went away')
  })
})

describe('waitForSettled', () => {
  it('returns the value once it has stayed the same for the quiet window', async () => {
    const started = Date.now()
    const value = await waitForSettled(async () => 3, { quietMs: 100, intervalMs: 10 })

    expect(value).toBe(3)
    expect(Date.now() - started).toBeGreaterThanOrEqual(90)
  })

  it('a change inside the window restarts it, so a late arrival is the value returned', async () => {
    const changeAt = Date.now() + 60
    // 0 until 60 ms, then 1: the change lands inside the 100 ms window, which starts over and
    // settles on the late value. A read made before the change would have returned the 0.
    const value = await waitForSettled(async () => (Date.now() >= changeAt ? 1 : 0), {
      quietMs: 100,
      intervalMs: 10,
    })

    expect(value).toBe(1)
  })

  it('compares structured values (a list of rows), not references', async () => {
    let reads = 0
    const value = await waitForSettled(
      async () => {
        reads++
        return reads < 4 ? [{ action: 'sign_in' }] : [{ action: 'sign_in' }, { action: 'extra' }]
      },
      { quietMs: 60, intervalMs: 10 }
    )

    expect(value).toHaveLength(2)
  })

  it('gives up with a sentence when the value never settles', async () => {
    let n = 0

    await expect(
      waitForSettled(async () => n++, {
        quietMs: 100,
        timeoutMs: 150,
        intervalMs: 10,
        what: 'the audit rows',
      })
    ).rejects.toThrow(/timed out after 150 ms waiting for the audit rows to settle/)
  })
})

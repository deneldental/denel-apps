/**
 * Task 8.21-D2 (P2-179) — today's sales draft belongs to the signed-in person.
 *
 * The draft lives in this browser's `localStorage` ("denel.todaySalesCart.v1"). It was never emptied at
 * sign-out, so the next person on that PC inherited it, and it kept a cost price per line that nothing
 * shows. Now it carries the id of the person it belongs to: the store reads a draft only for the person
 * the session says is signed in (`setOwner`), ignores one that names someone else, takes no write before it
 * knows who that is, and `clearTodaySalesCart()` (sign-in, sign-out) empties it and removes the stored key.
 *
 * A draft written before drafts had owners has no id: it is still read (the person who made it is the one
 * still signed in on the day of the release, and every hand-over empties the draft first), and its cost
 * price is dropped when it is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearTodaySalesCart, todaySalesCart } from '@/features/products/hooks/use-today-sales-cart'
import { localDateISO } from '@/shared/lib/dates'

const KEY = 'denel.todaySalesCart.v1'

const floss = { productId: 'p-floss', name: 'Floss', unitPrice: 1000, quantity: 2 }

/** Put a draft in the browser's storage the way an earlier visit left it. */
function storeDraft(draft: Record<string, unknown>) {
  localStorage.setItem(KEY, JSON.stringify(draft))
}

const stored = () => JSON.parse(localStorage.getItem(KEY) ?? 'null')

beforeEach(() => {
  localStorage.clear()
  clearTodaySalesCart()
})
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
  clearTodaySalesCart()
})

describe('whose draft it is', () => {
  it('shows the draft the signed-in person wrote', () => {
    storeDraft({ date: localDateISO(), userId: 'u1', items: [floss] })

    todaySalesCart.setOwner('u1')

    expect(todaySalesCart.getSnapshot().items).toEqual([floss])
  })

  it('ignores a draft that carries another person’s id', () => {
    storeDraft({ date: localDateISO(), userId: 'someone-else', items: [floss] })

    todaySalesCart.setOwner('u1')

    expect(todaySalesCart.getSnapshot().items).toEqual([])
    expect(todaySalesCart.getQuantity('p-floss')).toBe(0)
  })

  it('a hand-over without a clean sign-out: the next person starts with an empty draft, and their first write replaces it', () => {
    todaySalesCart.setOwner('ama')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    expect(stored().userId).toBe('ama')

    // Someone else signs in on the same browser; nothing emptied the draft in between.
    todaySalesCart.setOwner('kofi')
    expect(todaySalesCart.getSnapshot().items).toEqual([])

    todaySalesCart.add({ productId: 'p-gauze', name: 'Gauze', unitPrice: 500 })
    expect(stored()).toEqual({
      date: localDateISO(),
      userId: 'kofi',
      items: [{ productId: 'p-gauze', name: 'Gauze', unitPrice: 500, quantity: 1 }],
    })
  })

  it('naming the same person again keeps the draft, even where the browser cannot read its storage', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    // The browser's storage is gone (private mode, cleared): what the page holds is all there is.
    localStorage.clear()

    todaySalesCart.setOwner('u1')

    expect(todaySalesCart.getSnapshot().items).toEqual([{ ...floss, quantity: 1 }])
  })

  it('stamps the signed-in person’s id on every write', () => {
    todaySalesCart.setOwner('u1')

    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    expect(stored().userId).toBe('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    todaySalesCart.decrement('p-floss')
    todaySalesCart.remove('p-floss')
    expect(stored().userId).toBe('u1')
  })

  it('takes no write, and shows nothing, while it does not yet know who is signed in', () => {
    storeDraft({ date: localDateISO(), userId: 'u1', items: [floss] })
    // Not read before the session has said whose it is: the module may have loaded before anyone signed in.
    expect(todaySalesCart.getSnapshot().items).toEqual([])

    todaySalesCart.add({ productId: 'p-gauze', name: 'Gauze', unitPrice: 500 })

    expect(todaySalesCart.getSnapshot().items).toEqual([])
    // The person's own draft in storage is untouched by a write nobody owns.
    expect(stored().items).toEqual([floss])
  })

  it('a draft of another day is not today’s, whoever it belongs to', () => {
    storeDraft({ date: '2020-01-01', userId: 'u1', items: [floss] })

    todaySalesCart.setOwner('u1')

    expect(todaySalesCart.getSnapshot().items).toEqual([])
  })
})

describe('every kind of write names the owner (fix round 1)', () => {
  it('decrement stamps the owner on what it writes', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })

    todaySalesCart.decrement('p-floss')

    expect(stored()).toMatchObject({ userId: 'u1', items: [{ productId: 'p-floss', quantity: 1 }] })
  })

  it('remove stamps the owner on what it writes', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    todaySalesCart.add({ productId: 'p-gauze', name: 'Gauze', unitPrice: 500 })

    todaySalesCart.remove('p-floss')

    expect(stored()).toMatchObject({ userId: 'u1', items: [{ productId: 'p-gauze' }] })
  })

  // A page left open past midnight holds yesterday's draft: the next write starts today's, still the owner's.
  it.each([
    ['decrement', () => todaySalesCart.decrement('p-floss')],
    ['remove', () => todaySalesCart.remove('p-floss')],
  ])('%s on a page that was open past midnight starts today’s draft, stamped', (_what, write) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-24T10:00:00'))
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })

    vi.setSystemTime(new Date('2026-11-25T09:00:00'))
    write()

    expect(stored()).toEqual({ date: '2026-11-25', userId: 'u1', items: [] })
  })
})

describe('clearForDay (the report that took the lines)', () => {
  it('empties the draft only when the report was for the draft’s own day', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })

    // A late report for another day never held these lines.
    todaySalesCart.clearForDay('2000-01-01')
    expect(todaySalesCart.getQuantity('p-floss')).toBe(1)

    todaySalesCart.clearForDay(localDateISO())
    expect(todaySalesCart.getQuantity('p-floss')).toBe(0)
    // The draft stays the signed-in person's.
    todaySalesCart.add({ productId: 'p-gauze', name: 'Gauze', unitPrice: 500 })
    expect(stored().userId).toBe('u1')
  })
})

describe('a draft written before drafts had owners', () => {
  const old = {
    date: localDateISO(),
    items: [{ productId: 'p-floss', name: 'Floss', unitPrice: 1000, costPrice: 7000, quantity: 2 }],
  }

  it('is still read, without its cost price', () => {
    storeDraft(old)

    todaySalesCart.setOwner('u1')

    expect(todaySalesCart.getSnapshot().items).toEqual([floss])
    expect(todaySalesCart.getSnapshot().items[0]).not.toHaveProperty('costPrice')
  })

  it('is stamped with the signed-in person’s id, and still holds no cost price, once it is written again', () => {
    storeDraft(old)
    todaySalesCart.setOwner('u1')

    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })

    expect(stored()).toEqual({
      date: localDateISO(),
      userId: 'u1',
      items: [{ ...floss, quantity: 3 }],
    })
  })
})

describe('the draft no longer keeps a cost price', () => {
  it('a line holds the product, its name, the price it was added at and the quantity', () => {
    todaySalesCart.setOwner('u1')

    // A caller that still passes a cost has it left out (the type does not allow it, a stale caller may).
    todaySalesCart.add({
      productId: 'p-floss',
      name: 'Floss',
      unitPrice: 1000,
      costPrice: 7000,
    } as Parameters<typeof todaySalesCart.add>[0])

    expect(stored().items).toEqual([
      { productId: 'p-floss', name: 'Floss', unitPrice: 1000, quantity: 1 },
    ])
  })

  it('adding a product that is already in the draft refreshes the price it carries', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })

    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1200 })

    expect(todaySalesCart.getSnapshot().items).toEqual([
      { productId: 'p-floss', name: 'Floss', unitPrice: 1200, quantity: 2 },
    ])
  })
})

describe('clearTodaySalesCart (sign-in and sign-out)', () => {
  it('empties the draft, removes the stored key, and forgets whose it was', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    expect(localStorage.getItem(KEY)).not.toBeNull()

    clearTodaySalesCart()

    expect(localStorage.getItem(KEY)).toBeNull()
    expect(todaySalesCart.getSnapshot().items).toEqual([])
    // Nobody is signed in as far as the draft knows: a write is not taken until the session says who.
    todaySalesCart.add({ productId: 'p-gauze', name: 'Gauze', unitPrice: 500 })
    expect(todaySalesCart.getSnapshot().items).toEqual([])
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('tells the screens that show the draft', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })
    let told = 0
    const stop = todaySalesCart.subscribe(() => {
      told += 1
    })

    clearTodaySalesCart()

    stop()
    expect(told).toBeGreaterThan(0)
  })

  it('the report submit’s clear() empties the lines but keeps the person it belongs to', () => {
    todaySalesCart.setOwner('u1')
    todaySalesCart.add({ productId: 'p-floss', name: 'Floss', unitPrice: 1000 })

    todaySalesCart.clear()

    expect(todaySalesCart.getSnapshot().items).toEqual([])
    todaySalesCart.add({ productId: 'p-gauze', name: 'Gauze', unitPrice: 500 })
    expect(todaySalesCart.getSnapshot().items).toHaveLength(1)
    expect(stored().userId).toBe('u1')
  })
})

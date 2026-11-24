import { useSyncExternalStore } from 'react'

export type CartItem = {
  productId: string
  name: string
  /**
   * The price the product had when it was last added: a copy, kept to say what a product that is no longer
   * sold was worth. Every screen prices a line from the live product list, never from this.
   */
  unitPrice: number
  quantity: number
}

type CartState = {
  date: string // yyyy-mm-dd — cart is reset when the day flips
  /** The person the draft belongs to; null only for a draft written before drafts had owners. */
  userId: string | null
  items: CartItem[]
}

const STORAGE_KEY = 'denel.todaySalesCart.v1'

/** What a person is told when one more item would take the draft above the stock. */
export const NOT_ENOUGH_STOCK_MESSAGE = 'Insufficient stock to add another unit.'

/** May one more of a product go into the draft? `inCart` is what it holds already, `stock` the items on the shelf. */
export function canAddAnother(inCart: number, stock: number): boolean {
  return inCart + 1 <= stock
}

function todayKey(): string {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// Whose draft this is: the signed-in person, as the session says (`setOwner`). Until it says, the draft is
// not read and nothing is written, so a draft is never shown to, or taken from, a person nobody has named.
let ownerId: string | null = null

function emptyState(): CartState {
  return { date: todayKey(), userId: ownerId, items: [] }
}

/** The lines as the draft keeps them now: an older draft's cost price (or anything else extra) is left out. */
function readItems(raw: unknown[]): CartItem[] {
  const items: CartItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const { productId, name, unitPrice, quantity } = entry as Record<string, unknown>
    if (typeof productId !== 'string' || typeof quantity !== 'number' || quantity < 1) continue
    items.push({
      productId,
      name: typeof name === 'string' ? name : '',
      unitPrice: typeof unitPrice === 'number' ? unitPrice : 0,
      quantity,
    })
  }
  return items
}

function loadFromStorage(): CartState {
  if (typeof window === 'undefined') return emptyState()
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyState()
    const parsed = JSON.parse(raw) as { date?: unknown; userId?: unknown; items?: unknown }
    if (typeof parsed?.date !== 'string' || !Array.isArray(parsed.items)) return emptyState()
    if (parsed.date !== todayKey()) return emptyState()
    // Another person's draft is not this person's. One with no id was written before drafts had owners.
    if (typeof parsed.userId === 'string' && parsed.userId !== ownerId) return emptyState()
    return { date: parsed.date, userId: ownerId, items: readItems(parsed.items) }
  } catch {
    return emptyState()
  }
}

function persist(state: CartState) {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // quota / private mode — ignore; cart is best-effort
  }
}

let state: CartState = emptyState()
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

function setState(next: CartState) {
  state = next
  persist(state)
  emit()
}

export const todaySalesCart = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },

  getSnapshot(): CartState {
    return state
  },

  /**
   * Say whose draft this is: the signed-in person, once the session has been read (`DashboardLayout`).
   * The draft in storage is read for that person only; one that names someone else is ignored (the next
   * write replaces it).
   */
  setOwner(userId: string) {
    if (userId === ownerId) return
    ownerId = userId
    state = loadFromStorage()
    emit()
  },

  add(input: { productId: string; name: string; unitPrice: number }) {
    if (ownerId === null) return
    const day = todayKey()
    const items = state.date === day ? state.items.slice() : []
    const line = { productId: input.productId, name: input.name, unitPrice: input.unitPrice }
    const idx = items.findIndex((i) => i.productId === input.productId)
    if (idx >= 0) {
      items[idx] = { ...line, quantity: items[idx].quantity + 1 }
    } else {
      items.push({ ...line, quantity: 1 })
    }
    setState({ date: day, userId: ownerId, items })
  },

  decrement(productId: string) {
    if (ownerId === null) return
    const day = todayKey()
    if (state.date !== day) {
      setState({ date: day, userId: ownerId, items: [] })
      return
    }
    const items = state.items
      .map((i) => (i.productId === productId ? { ...i, quantity: i.quantity - 1 } : i))
      .filter((i) => i.quantity > 0)
    setState({ date: day, userId: ownerId, items })
  },

  remove(productId: string) {
    if (ownerId === null) return
    const day = todayKey()
    if (state.date !== day) {
      setState({ date: day, userId: ownerId, items: [] })
      return
    }
    setState({
      date: day,
      userId: ownerId,
      items: state.items.filter((i) => i.productId !== productId),
    })
  },

  /** Empty the lines (a submitted report took them); the draft stays the signed-in person's. */
  clear() {
    setState({ date: todayKey(), userId: ownerId, items: [] })
  },

  /**
   * Empty the lines because a report for `day` took them: only the draft of that day. A late report for another
   * day (an administrator's missed report) never held today's lines, so it must not throw them away.
   */
  clearForDay(day: string) {
    if (state.date === day) todaySalesCart.clear()
  },

  /** Quantity already in cart for a given product (0 if missing). */
  getQuantity(productId: string): number {
    if (state.date !== todayKey()) return 0
    return state.items.find((i) => i.productId === productId)?.quantity ?? 0
  },
}

/**
 * Empty the draft for good: the lines go, the stored key is removed and the draft forgets whose it was.
 * Called at every sign-in and sign-out, so the next person on this browser starts from nothing; the
 * session names the owner again once it is read.
 */
export function clearTodaySalesCart() {
  ownerId = null
  state = emptyState()
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // private mode — nothing was stored
  }
  emit()
}

export function useTodaySalesCart(): CartState {
  return useSyncExternalStore(todaySalesCart.subscribe, todaySalesCart.getSnapshot)
}

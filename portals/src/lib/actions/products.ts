import { api } from '@/lib/api-client'
import type { items } from '@/lib/db/schema'

/**
 * What a product form sends. A retail product is counted in single ITEMS: `stockQuantity` is a number of
 * items and `costPrice` the cost of ONE item, so a form has no pack to send (the server ignores one and
 * answers every product with a pack of 1).
 */
export type ProductInput = Omit<typeof items.$inferInsert, 'quantityPerPack'>

export async function getProducts() {
  return api.get<any[]>('/api/products')
}

export async function getProduct(id: string) {
  return api.get<any>(`/api/products/${id}`)
}

export async function createProduct(data: ProductInput) {
  const res = await api.post<any>('/api/products', data)
  return res
}

export async function updateProduct(id: string, data: Partial<ProductInput>) {
  return api.patch<any>(`/api/products/${id}`, data)
}

export async function deleteProduct(id: string) {
  const res = await api.delete<any>(`/api/products/${id}`)
  return res
}

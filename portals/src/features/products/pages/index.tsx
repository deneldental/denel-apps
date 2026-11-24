import { useQuery } from '@tanstack/react-query'
import { getProducts } from '@/lib/actions/products'
import { getProductsLockStatus } from '@/lib/actions/settings'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import type { Product } from './columns'
import { ProductsClient } from './products-client'

export default function ProductsPage() {
  // A failed read is an ERROR in the cache, never an empty list: the daily report and the picker read this
  // same key, and a cached `[]` told them every product was gone.
  const productsQuery = useApiQuery<Product[]>(queryKeys.products.list(), () => getProducts())
  const productsLoading = productsQuery.isLoading

  const { data: lockStatus = { isLocked: false, isAdmin: false }, isLoading: lockLoading } =
    useQuery({
      queryKey: queryKeys.settings.locks(),
      queryFn: async () => {
        const result = await getProductsLockStatus()
        return result.success
          ? (result.data as { isLocked: boolean; isAdmin: boolean })
          : { isLocked: false, isAdmin: false }
      },
    })

  if (productsLoading || lockLoading) return null

  return (
    <ProductsClient
      products={productsQuery.data ?? null}
      isLocked={lockStatus.isLocked}
      isAdmin={lockStatus.isAdmin}
    />
  )
}

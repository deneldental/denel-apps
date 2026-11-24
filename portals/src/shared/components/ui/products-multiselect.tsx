import { ChevronDown, Minus, Plus, Search, X } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { getProducts } from '@/lib/actions/products'
import type { items } from '@/lib/db/schema'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { Badge } from '@/shared/components/ui/badge'
import { Button } from '@/shared/components/ui/button'
import { Checkbox } from '@/shared/components/ui/checkbox'
import { Input } from '@/shared/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/components/ui/popover'
import { ScrollArea } from '@/shared/components/ui/scroll-area'

type Product = typeof items.$inferSelect

/** The items on the shelf: stock is counted in single items. */
const stockOf = (product: Product) => product.stockQuantity ?? 0

type ProductEntry = {
  id: string
  quantity: number
}

interface ProductsMultiSelectProps {
  value: ProductEntry[] // Array of { id, quantity }
  onChange: (value: ProductEntry[]) => void
  placeholder?: string
  disabled?: boolean
  className?: string
}

export function ProductsMultiSelect({
  value,
  onChange,
  placeholder = 'Select products...',
  disabled = false,
  className,
}: ProductsMultiSelectProps) {
  const [open, setOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const productsQuery = useApiQuery<Product[]>(queryKeys.products.list(), getProducts)
  const productsList = productsQuery.data ?? []
  const isLoading = productsQuery.isLoading
  // Once the list has been READ, an entry it does not hold is a product that is no longer sold.
  const listRead = productsQuery.data !== undefined

  // Filter products based on search query
  const filteredProducts = useMemo(() => {
    if (!searchQuery.trim()) {
      return productsList
    }
    const query = searchQuery.toLowerCase()
    return productsList.filter(
      (product) =>
        product.name.toLowerCase().includes(query) ||
        product.sku?.toLowerCase().includes(query) ||
        product.category?.toLowerCase().includes(query)
    )
  }, [productsList, searchQuery])

  // Get selected products with their quantities
  const selectedProducts = useMemo(() => {
    return value
      .map((entry) => {
        const product = productsList.find((p) => p.id === entry.id)
        return product ? { ...product, quantity: entry.quantity } : null
      })
      .filter(Boolean) as (Product & { quantity: number })[]
  }, [productsList, value])

  // Lines the list does not hold (a product deleted or no longer sold since it was picked): shown, so they
  // can be taken out; the server refuses a report that sells one.
  const unlistedEntries = useMemo(
    () => (listRead ? value.filter((entry) => !productsList.some((p) => p.id === entry.id)) : []),
    [listRead, productsList, value]
  )

  const toggleProduct = (productId: string) => {
    const existing = value.find((entry) => entry.id === productId)
    if (existing) {
      onChange(value.filter((entry) => entry.id !== productId))
      return
    }
    // A product with nothing on the shelf cannot be sold: the server would refuse the whole report.
    const product = productsList.find((p) => p.id === productId)
    if (!product || stockOf(product) < 1) return
    onChange([...value, { id: productId, quantity: 1 }])
  }

  const updateQuantity = (productId: string, delta: number) => {
    const product = productsList.find((p) => p.id === productId)
    // Never above the items on the shelf, never below one (a product that has run out is taken out with
    // its checkbox, not by counting down to nothing).
    const ceiling = Math.max(1, product ? stockOf(product) : 1)
    onChange(
      value.map((entry) => {
        if (entry.id === productId) {
          const newQuantity = Math.min(ceiling, Math.max(1, entry.quantity + delta))
          return { ...entry, quantity: newQuantity }
        }
        return entry
      })
    )
  }

  const removeProduct = (productId: string, e: React.MouseEvent | React.KeyboardEvent) => {
    e.stopPropagation()
    onChange(value.filter((entry) => entry.id !== productId))
  }

  /** The little remove button inside a chip: a span (the chip sits inside the trigger button), named for what it removes. */
  const removeButtonProps = (productId: string, label: string) => ({
    role: 'button' as const,
    tabIndex: 0,
    'aria-label': label,
    className:
      'ml-1 ring-offset-background rounded-full outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 cursor-pointer inline-flex items-center justify-center',
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        removeProduct(productId, e)
      }
    },
    onMouseDown: (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
    },
    onClick: (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      removeProduct(productId, e)
    },
  })

  const getQuantity = (productId: string) => {
    const entry = value.find((e) => e.id === productId)
    return entry?.quantity || 0
  }

  // Reset search when popover closes
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSearchQuery('')
    }
  }, [open])

  return (
    <div className="space-y-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className={cn(
              'w-full justify-between min-h-[40px] h-auto',
              !value.length && 'text-muted-foreground',
              className
            )}
            disabled={disabled}
          >
            <div className="flex flex-wrap gap-1 flex-1">
              {selectedProducts.length === 0 && unlistedEntries.length === 0 ? (
                <span className="text-muted-foreground">{placeholder}</span>
              ) : (
                <>
                  {selectedProducts.map((product) => (
                    <Badge key={product.id} variant="secondary" className="mr-1 mb-1">
                      {product.name} ({product.quantity})
                      <span {...removeButtonProps(product.id, `Remove ${product.name}`)}>
                        <X className="h-3 w-3 text-muted-foreground hover:text-foreground" />
                      </span>
                    </Badge>
                  ))}
                  {unlistedEntries.map((entry) => (
                    <Badge key={entry.id} variant="destructive" className="mr-1 mb-1">
                      No longer sold ({entry.quantity})
                      <span
                        {...removeButtonProps(
                          entry.id,
                          'Remove the product that is no longer sold'
                        )}
                      >
                        <X className="h-3 w-3" />
                      </span>
                    </Badge>
                  ))}
                </>
              )}
            </div>
            <ChevronDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[400px] p-0" align="start">
          <div className="p-2 border-b">
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search products..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8"
              />
            </div>
          </div>
          <ScrollArea className="h-[300px]">
            {isLoading ? (
              <div className="p-4 text-center text-sm text-muted-foreground">
                Loading products...
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="p-4 text-center text-sm text-muted-foreground">
                No products found.
              </div>
            ) : (
              <div className="p-2">
                {filteredProducts.map((product) => {
                  const isSelected = value.some((e) => e.id === product.id)
                  const quantity = getQuantity(product.id)
                  const stock = stockOf(product)
                  const outOfStock = stock < 1
                  return (
                    <div
                      key={product.id}
                      className="flex items-center space-x-2 p-2 hover:bg-accent rounded-md"
                    >
                      <Checkbox
                        aria-label={`Select ${product.name}`}
                        checked={isSelected}
                        disabled={outOfStock && !isSelected}
                        onCheckedChange={() => toggleProduct(product.id)}
                      />
                      <label className="flex-1 cursor-pointer">
                        <span className="font-medium">{product.name}</span>
                        {product.sku && (
                          <span className="text-xs text-muted-foreground ml-2">
                            (SKU: {product.sku})
                          </span>
                        )}
                      </label>
                      {outOfStock ? (
                        <Badge variant="destructive" className="shrink-0">
                          Out of stock
                        </Badge>
                      ) : (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {stock} in stock
                        </span>
                      )}
                      {isSelected && (
                        <div
                          className="flex items-center gap-2"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-7 w-7"
                            aria-label={`Remove one ${product.name}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              updateQuantity(product.id, -1)
                            }}
                          >
                            <Minus className="h-3 w-3" />
                          </Button>
                          <span className="w-8 text-center text-sm font-medium">{quantity}</span>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-7 w-7"
                            aria-label={`Add one ${product.name}`}
                            disabled={quantity >= stock}
                            onClick={(e) => {
                              e.stopPropagation()
                              updateQuantity(product.id, 1)
                            }}
                          >
                            <Plus className="h-3 w-3" />
                          </Button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </ScrollArea>
        </PopoverContent>
      </Popover>
    </div>
  )
}

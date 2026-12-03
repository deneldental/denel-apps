import { api } from '@/lib/api-client'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'
import { cn } from '@/lib/utils'
import { Button } from '@/shared/components/ui/button'
import { Label } from '@/shared/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui/select'
import type { XrayType } from '../types'
import {
  NO_XRAY_TYPES_MESSAGE,
  XRAY_TYPE_LABEL,
  XRAY_TYPE_PRICE_HINT,
  XRAY_TYPES_UNREAD_MESSAGE,
  xrayTypesState,
} from '../utils/xray-type-choice'

interface XrayTypeFieldProps {
  /** The chosen type's id, or '' while none is chosen. */
  value: string
  onValueChange: (typeId: string) => void
  /** The trigger's id, which the label names; give each field on one page its own. */
  id?: string
  className?: string
}

/**
 * The "X-ray type *" box of the Add X-ray sheet: required, so the sheet keeps its Save off until `value` is
 * set, with the line that says where the price comes from, and the two sentences for a list that is empty and
 * one that could not be read. It reads the types itself (only the ones switched on); the words and the states
 * live in `utils/xray-type-choice.ts`.
 */
export function XrayTypeField({
  value,
  onValueChange,
  id = 'xray-type',
  className,
}: XrayTypeFieldProps) {
  const typesQuery = useApiQuery<XrayType[]>(
    queryKeys.xrays.types(),
    () => api.get<XrayType[]>('/api/xrays/types'),
    { select: (rows) => rows.filter((t) => t.active) }
  )
  const types = typesQuery.data ?? []
  const state = xrayTypesState(typesQuery)

  return (
    <div className={cn('space-y-2', className)}>
      <Label htmlFor={id}>{XRAY_TYPE_LABEL}</Label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger id={id}>
          <SelectValue placeholder="Select a type" />
        </SelectTrigger>
        <SelectContent>
          {types.map((t) => (
            <SelectItem key={t.id} value={t.id}>
              {t.displayName}
            </SelectItem>
          ))}
          {/* Said only for a list that came back empty: while it is read, or when the read failed, there is
              no answer to give. */}
          {state === 'empty' && (
            <SelectItem value="_none" disabled>
              No types configured
            </SelectItem>
          )}
        </SelectContent>
      </Select>
      {state === 'unread' ? (
        <div className="flex items-center gap-2">
          <span role="alert" className="text-sm text-destructive-text">
            {XRAY_TYPES_UNREAD_MESSAGE}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={typesQuery.isFetching}
            onClick={() => void typesQuery.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {state === 'empty' ? NO_XRAY_TYPES_MESSAGE : XRAY_TYPE_PRICE_HINT}
        </p>
      )}
    </div>
  )
}

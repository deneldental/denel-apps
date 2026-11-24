import { useCallback, useEffect, useRef, useState } from 'react'
import { authClient } from '@/lib/auth-client'

export type Permission = {
  module: string
  action: string
}

export type DynamicMenuItem = {
  module: string
  label: string
  href: string
  iconName: string
  children?: DynamicMenuItem[]
}

export type PermissionsData = {
  roleId: string
  roleName: string
  isAdmin: boolean
  permissions: Record<string, string[]>
  menuItems: DynamicMenuItem[]
}

type UsePermissionsReturn = {
  permissions: Record<string, string[]>
  menuItems: DynamicMenuItem[]
  isAdmin: boolean
  roleId: string | null
  roleName: string | null
  isLoading: boolean
  error: string | null
  hasPermission: (module: string, action: string) => boolean
  canAccess: (module: string) => boolean
  refetch: () => Promise<void>
}

const API_URL = import.meta.env.VITE_API_URL

export function usePermissions(): UsePermissionsReturn {
  const [data, setData] = useState<PermissionsData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // The number of the latest load. Only the latest may change state, so an answer that arrives after a
  // newer load was started cannot overwrite the newer one.
  const latestLoad = useRef(0)
  // Whether a good answer has ever been applied. A failed background refresh keeps the permissions it holds;
  // with none held yet it reports the failure like a foreground load, so a failure never ends with no data
  // and no error.
  const hasGoodData = useRef(false)

  // `isLoading` means "the first answer has not arrived yet", not "a refresh is running": pages hold their
  // whole render back while it is up, so raising it for a refresh unmounted every open dialog and form on
  // them. A foreground load (the first one, an explicit `refetch()`) shows it and reports a failure. A
  // background load (the tab came back to the front) shows nothing: it replaces the data when it succeeds
  // and keeps what is held when it fails, because the server enforces every permission anyway.
  const load = useCallback(async (background: boolean) => {
    const thisLoad = ++latestLoad.current
    const isLatest = () => thisLoad === latestLoad.current
    try {
      if (!background) {
        setIsLoading(true)
        setError(null)
      }

      const { data: session, error: sessionError } = await authClient.getSession()
      if (!isLatest()) return
      if (!session?.user) {
        // Signed out is `data: null` with no error. An error answer (a 5xx, a 429) says nothing about who is
        // signed in: it is a failure like any other.
        if (sessionError) throw new Error(sessionError.message || 'Failed to read the session')
        setData(null)
        return
      }

      const response = await fetch(`${API_URL}/api/auth/permissions`, {
        credentials: 'include',
        headers: {
          'X-App-Id': 'portal',
        },
      })

      if (!response.ok) {
        throw new Error('Failed to fetch permissions')
      }

      const result = await response.json()
      if (!isLatest()) return
      if (result.success && result.data) {
        setData(result.data)
        hasGoodData.current = true
        setError(null)
      } else {
        throw new Error(result.error || 'Unknown error')
      }
    } catch (err) {
      console.error('[usePermissions] Error:', err)
      if (isLatest() && (!background || !hasGoodData.current)) {
        setError(err instanceof Error ? err.message : 'Failed to fetch permissions')
        setData(null)
      }
    } finally {
      if (isLatest()) setIsLoading(false)
    }
  }, [])

  // No argument on purpose: `refetch` is handed straight to handlers (`onClick={refetch}`), and their event
  // would otherwise be read as `background`.
  const refetch = useCallback(() => load(false), [load])

  useEffect(() => {
    load(false)
  }, [load])

  // Refresh when the tab becomes visible again — catches role changes made by an admin while this tab was in
  // the background — without raising the loading state (see `load`).
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        load(true)
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [load])

  const hasPermission = useCallback(
    (module: string, action: string): boolean => {
      if (!data) return false
      if (data.isAdmin) return true
      const actions = data.permissions[module]
      return Array.isArray(actions) && actions.includes(action)
    },
    [data]
  )

  const canAccess = useCallback(
    (module: string): boolean => {
      return hasPermission(module, 'read')
    },
    [hasPermission]
  )

  return {
    permissions: data?.permissions ?? {},
    menuItems: data?.menuItems ?? [],
    isAdmin: data?.isAdmin ?? false,
    roleId: data?.roleId ?? null,
    roleName: data?.roleName ?? null,
    isLoading,
    error,
    hasPermission,
    canAccess,
    refetch,
  }
}

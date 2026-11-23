import { api } from '@/lib/api-client'
import { useApiQuery } from '@/lib/query'
import { queryKeys } from '@/lib/query-keys'

type Visibility = Record<string, boolean>

/**
 * The set of module ids the admin has hidden from navigation, from
 * `settings/kv/module_visibility`. Shared by the desktop sidebar and the
 * mobile drawer so they show the same thing off one fetch, and cached under
 * `queryKeys.settings.kv('module_visibility')` — the Settings section
 * invalidates that key on toggle, so the nav updates without a reload.
 *
 * A module is hidden only when its flag is explicitly `false`; anything else
 * (missing key, missing flag) means visible.
 *
 * `hiddenIds` is empty both when nothing is hidden and when the setting has not
 * been read yet (loading, disabled, or failed), so a reader that must not act on
 * a guess asks `loaded`: true only once the setting has actually been read
 * (a clinic that never saved it reads as loaded and empty). The Insurance card
 * and method (`useInsuranceEnabled`) fail closed on it; the route guard waits
 * for it before it refuses a page.
 *
 * The read is session-guarded, so the shell passes `enabled` only once the
 * session is known to belong to someone: a signed-out visit to a protected
 * address draws the shell for a moment, and asking then is a 401 in the
 * console of the sign-in page.
 */
const EMPTY_SET = new Set<string>()

export function useModuleVisibility(enabled = true): {
  hiddenIds: Set<string>
  isLoading: boolean
  /**
   * The setting has been read: there is an answer to act on, from this request or an earlier one
   * (a refresh that fails later does not unread it). Not loading, not disabled, not failed.
   */
  loaded: boolean
} {
  const query = useApiQuery(
    queryKeys.settings.kv('module_visibility'),
    () => api.get<Visibility | null>('/api/settings/kv/module_visibility'),
    {
      enabled,
      staleTime: 5 * 60_000,
      select: (data): Set<string> => {
        const hidden = new Set<string>()
        for (const [id, visible] of Object.entries(data ?? {})) {
          if (visible === false) hidden.add(id)
        }
        return hidden
      },
    }
  )

  return {
    hiddenIds: query.data ?? EMPTY_SET,
    isLoading: query.isLoading,
    loaded: query.data !== undefined,
  }
}

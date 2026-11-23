import { usePermissions as usePermissionsPayload } from '@/lib/permissions-context'

/**
 * Who "the receptionist" is (Task 8.18, P2-130): the receptionist ROLE, and never an administrator.
 *
 * One rule for the screens that are for the front desk alone. The Overview chooses her layout by it (the
 * endpoint behind that layout, `/api/dashboard/receptionist/stats`, is chosen by the role too), and the
 * in-clinic bell (`AppointmentAlertMonitor`) rings for her and nobody else: "Only Reception, the front
 * desk prepares for arrivals". A permission given to someone on top of another role does not make them
 * the receptionist, and a role guessed from what it may do (the old way) sent the seeded Receptionist,
 * who reads medical records, to the administrator's layout.
 */
export function isReceptionistRole(who: { isAdmin: boolean; roleId: string | null }): boolean {
  return !who.isAdmin && who.roleId === 'receptionist'
}

/**
 * The rule over the permissions the signed-in layout already holds (`PermissionsProvider`, read once when
 * the layout loads), for a component inside it, such as the bell. It asks the server for nothing of its own:
 * the fetching `usePermissions()` of `shared/hooks/use-permissions` reads the permissions again on every
 * mount and every time the tab is back in view, and says "loading" for each of those reads. It fails
 * closed: until the payload has arrived (`null`) nobody is the receptionist.
 *
 * A screen outside the provider, or one that already holds its own fetching `usePermissions()` result (the
 * Overview page), asks `isReceptionistRole` with what it has: two fetching hooks in one screen would not
 * finish together.
 */
export function useIsReceptionist(): { isReceptionist: boolean; isLoading: boolean } {
  const payload = usePermissionsPayload()
  if (payload === null) return { isReceptionist: false, isLoading: true }
  return {
    isReceptionist: isReceptionistRole({
      isAdmin: payload.isAdmin,
      roleId: payload.roleId ?? null,
    }),
    isLoading: false,
  }
}

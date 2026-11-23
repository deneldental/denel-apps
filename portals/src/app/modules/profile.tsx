import { Route } from 'react-router-dom'
import ProfilePage from '@/features/profile/pages/index'
import type { Module } from './types'

/**
 * My profile (P1-04) — the signed-in person's own account, reached from the name menu, not the
 * sidebar. No permission: every role may open it (`SELF_SERVICE_PREFIXES` in route-access.ts).
 */
export const profileModule: Module = {
  id: 'profile',
  label: 'My profile',
  order: 99,
  routes: [<Route key="profile" path="/profile" element={<ProfilePage />} />],
  navItems: [],
}

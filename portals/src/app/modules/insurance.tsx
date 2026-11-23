import { ShieldCheck } from 'lucide-react'
import { Route } from 'react-router-dom'
import InsurancePage from '@/features/insurance/pages/index'
import type { Module } from './types'

export const insuranceModule: Module = {
  id: 'insurance',
  label: 'Insurance',
  order: 11.0,
  // Empty list = admin-only: admins bypass this check, every other role (doctors
  // included) no longer sees Insurance in the sidebar. The route stays registered.
  //
  // Insurance is also switched off clinic-wide until the clinic uses it (Settings → Module
  // Visibility, `insurance: false`; migration 0245 seeds it). While it is off the menu entry is hidden
  // for everyone, administrators included (`getAllNavItems`), the Insurance card and payment method
  // are not offered (`useInsuranceEnabled`), and /insurance is closed to everyone but an
  // administrator (`DashboardLayout`). An administrator can still open the page, and switching the
  // setting back on restores all of it with no deploy.
  allowedRoles: ['receptionist'],
  routes: [<Route key="insurance" path="/insurance" element={<InsurancePage />} />],
  navItems: [
    {
      label: 'Insurance',
      to: '/insurance',
      icon: ShieldCheck,
    },
  ],
}

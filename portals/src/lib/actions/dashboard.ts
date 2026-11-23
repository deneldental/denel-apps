import { api } from '@/lib/api-client'

// The three stats loaders answer `null` when the figures could not be READ (the server refused the
// caller, failed, or could not be reached). The Overview says "Not available to you" for a null; it
// used to turn the missing answer into zeros, which read as "no patients, GH₵0 revenue".

export async function getDashboardStats(period: 'day' | 'week' | 'month' = 'month') {
  const res = await api.get<any>(`/api/dashboard/stats?period=${period}`)
  return res.success ? (res.data ?? null) : null
}

export async function getDoctorDashboardStats() {
  const res = await api.get<any>('/api/dashboard/doctor/stats')
  return res.success ? (res.data ?? null) : null
}

export async function getReceptionistDashboardStats(period: 'day' | 'week' | 'month' = 'day') {
  const res = await api.get<any>(`/api/dashboard/receptionist/stats?period=${period}`)
  return res.success ? (res.data ?? null) : null
}

export async function getUpcomingAppointments(limit = 10) {
  const res = await api.get<any[]>(`/api/dashboard/upcoming-appointments?limit=${limit}`)
  return res.data || []
}

export async function getRecentReports(limit = 7) {
  const res = await api.get<any[]>(`/api/dashboard/recent-reports?limit=${limit}`)
  return res.data || []
}

export async function getLowStockItems(limit = 10) {
  const res = await api.get<any[]>(`/api/dashboard/low-stock?limit=${limit}`)
  return res.data || []
}

export async function getRecentMedicalRecords(limit = 10) {
  const res = await api.get<any[]>(`/api/dashboard/recent-medical-records?limit=${limit}`)
  return res.data || []
}

export async function getBirthdaysAndFollowups() {
  const res = await api.get<any>('/api/dashboard/alerts')
  return res.data
}

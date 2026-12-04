import type { AppointmentStatus } from '@/lib/types'

/** The fields to save when an appointment moves to `status` (arrival / start times are kept for reports). */
export function statusPatch(status: AppointmentStatus): Record<string, unknown> {
  const now = new Date().toISOString()
  if (status === 'arrived') return { status, arrived_at: now }
  if (status === 'in_service') return { status, started_at: now }
  if (status === 'confirmed' || status === 'pending') return { status, arrived_at: null, started_at: null }
  return { status }
}

export const STATUS_WORD: Record<AppointmentStatus, string> = {
  pending: 'Pending', confirmed: 'Confirmed', arrived: 'Arrived', in_service: 'In service',
  completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show',
}

/** Next step at the front desk: confirm → arrived → in service → checkout. */
export function nextStep(status: AppointmentStatus): 'confirmed' | 'arrived' | 'in_service' | 'checkout' | null {
  if (status === 'pending') return 'confirmed'
  if (status === 'confirmed') return 'arrived'
  if (status === 'arrived') return 'in_service'
  if (status === 'in_service') return 'checkout'
  return null
}

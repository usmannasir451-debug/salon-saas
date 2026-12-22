import type { AppointmentStatus } from '@/lib/types'

export type SvcRef = { id: string; name: string; price: number; duration: number
  processing_minutes?: number | null; finishing_minutes?: number | null; buffer_before?: number | null; buffer_after?: number | null }

/** The services of an appointment in order (for timing). */
export function apptServices(a: CalAppt): SvcRef[] {
  const list = (a.appointment_services ?? []).map((x) => x.services).filter(Boolean) as SvcRef[]
  return list.length ? list : a.services ? [a.services] : []
}

export type CalAppt = {
  id: string
  client_name: string
  client_phone: string | null
  client_email: string | null
  appointment_date: string
  appointment_time: string
  status: AppointmentStatus
  payment_status: 'unpaid' | 'paid' | null
  notes: string | null
  source: 'staff' | 'online' | null
  staff_id: string | null
  branch_id: string | null
  service_id: string | null
  duration_override: number | null
  services: SvcRef | null
  appointment_services: { services: SvcRef | null }[] | null
  /** appointments booked together (a person per service) share a group */
  group_id?: string | null
}

export type CalStaff = { id: string; name: string; is_active: boolean | null; photo_url?: string | null }
export type CalBranch = { id: string; name: string }
export type BizHours = { weekday: number; opens: string; closes: string; branch_id: string | null; opens2?: string | null; closes2?: string | null; is_open?: boolean | null }
export type StaffHours = { staff_id: string; weekday: number; starts: string; ends: string }
export type BlockedTime = {
  id: string
  staff_id: string | null
  branch_id: string | null
  block_date: string
  starts: string
  ends: string
  reason: string | null
}

export const STATUS_STYLE: Record<string, { card: string; dot: string; label: string }> = {
  pending:   { card: 'bg-amber-50 border-amber-400 text-amber-950',     dot: 'bg-amber-400',   label: 'Pending' },
  confirmed: { card: 'bg-emerald-50 border-emerald-500 text-emerald-950', dot: 'bg-emerald-500', label: 'Confirmed' },
  arrived:   { card: 'bg-violet-50 border-violet-500 text-violet-950',  dot: 'bg-violet-500',  label: 'Arrived · waiting' },
  in_service:{ card: 'bg-pink-50 border-pink-500 text-pink-950',        dot: 'bg-pink-500',    label: 'In service' },
  completed: { card: 'bg-sky-50 border-sky-500 text-sky-950',           dot: 'bg-sky-500',     label: 'Completed' },
  cancelled: { card: 'bg-zinc-50 border-zinc-300 text-zinc-500',        dot: 'bg-zinc-300',    label: 'Cancelled' },
  no_show:   { card: 'bg-rose-50 border-rose-300 text-rose-700',        dot: 'bg-rose-400',    label: 'No-show' },
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export const HATCH = 'repeating-linear-gradient(135deg, rgba(100,116,139,.16) 0 6px, rgba(100,116,139,.04) 6px 12px)'

export function serviceNames(a: CalAppt): string[] {
  const list = (a.appointment_services ?? []).map((x) => x.services?.name).filter(Boolean) as string[]
  if (list.length) return list
  return a.services?.name ? [a.services.name] : []
}

/** Soft pastel per service (stable for a given service id), Mangomint-style calendar blocks. */
export const SERVICE_PALETTE = [
  { bg: '#f7d6e4', text: '#5e1838', sub: '#8f3a63' },   // blush
  { bg: '#e0daf8', text: '#2c2771', sub: '#5a52a8' },   // lavender
  { bg: '#c6ebe9', text: '#0f4f4c', sub: '#2f7672' },   // aqua
  { bg: '#fce1cf', text: '#6b3410', sub: '#9a5a2c' },   // peach
  { bg: '#d6e5f9', text: '#1f3d6b', sub: '#466a9c' },   // sky
  { bg: '#d3eedb', text: '#14532f', sub: '#3c7a52' },   // mint
  { bg: '#f5ebbd', text: '#5c4500', sub: '#86701c' },   // butter
  { bg: '#e5e4ec', text: '#2b2a3e', sub: '#5f5e74' },   // stone
]

export function serviceColor(serviceId: string | null | undefined) {
  if (!serviceId) return SERVICE_PALETTE[7]
  let h = 0
  for (let i = 0; i < serviceId.length; i++) h = (h * 31 + serviceId.charCodeAt(i)) >>> 0
  return SERVICE_PALETTE[h % 7]
}

export function primaryServiceId(a: CalAppt): string | null {
  return a.appointment_services?.[0]?.services?.id ?? a.services?.id ?? a.service_id
}

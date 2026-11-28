import type { AppointmentStatus } from '@/lib/types'

export type SvcRef = { id: string; name: string; price: number; duration: number }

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
}

export type CalStaff = { id: string; name: string; is_active: boolean | null }
export type CalBranch = { id: string; name: string }
export type BizHours = { weekday: number; opens: string; closes: string; branch_id: string | null }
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

// Client directory helpers — pure functions, unit-tested in tests/logic.test.ts

/** Same rule as public.phone_key(): digits only, last 10 digits. */
export function phoneKey(p: string | null | undefined): string | null {
  const d = (p ?? '').replace(/\D/g, '')
  if (!d) return null
  return d.length >= 10 ? d.slice(-10) : d
}

/**
 * WhatsApp link for any country. International numbers (+ or 00) are used as-is;
 * local numbers ("0300…") get the salon's country code (from Settings → country).
 */
export function whatsappUrl(phone: string | null | undefined, phonePrefix: string, text?: string): string | null {
  const raw = (phone ?? '').trim()
  let d = raw.replace(/\D/g, '')
  if (d.length < 7) return null
  const cc = phonePrefix.replace(/\D/g, '')
  if (raw.startsWith('+')) { /* already international */ }
  else if (d.startsWith('00')) d = d.slice(2)
  else if (cc && d.startsWith(cc) && d.length > 10) { /* already has the country code */ }
  else if (d.startsWith('0')) { if (!cc) return null; d = cc + d.slice(1) }
  else if (cc && d.length <= 10) d = cc + d
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ''}`
}

export type ClientRow = {
  key: string
  name: string
  phone: string
  email: string | null
  birthday: string | null
  notes: string | null
  first_visit: string | null
  last_visit: string | null
  visits: number
  spend: number
  avg_ticket: number
  avg_gap_days: number | null
  no_shows: number
  cancellations: number
  next_appointment: string | null
  upcoming: number
  top_service: string | null
  service_ids: string[]
  membership: string | null
  package: string | null
  loyalty: number
  created: string | null
}

export type SegmentKey =
  | 'new' | 'regular' | 'vip' | 'at_risk' | 'lapsed' | 'one_time'
  | 'booked' | 'members' | 'birthdays' | 'no_shows' | 'never_visited'

export const SEGMENTS: { key: SegmentKey; label: string; hint: string }[] = [
  { key: 'new', label: 'New clients', hint: 'First visit in the last 30 days' },
  { key: 'regular', label: 'Regulars', hint: '3+ visits and seen in the last 90 days' },
  { key: 'vip', label: 'VIP', hint: 'Top 10% by lifetime spend' },
  { key: 'at_risk', label: 'At risk', hint: 'Returning clients who are overdue for a visit' },
  { key: 'lapsed', label: 'Lapsed', hint: 'No visit in 90+ days' },
  { key: 'one_time', label: 'Didn’t return', hint: 'One visit, 30+ days ago, nothing booked' },
  { key: 'booked', label: 'Booked', hint: 'Has an upcoming appointment' },
  { key: 'members', label: 'Members', hint: 'Active membership or package' },
  { key: 'birthdays', label: 'Birthdays', hint: 'Birthday this month' },
  { key: 'no_shows', label: 'No-show risk', hint: '2 or more no-shows' },
  { key: 'never_visited', label: 'Not visited yet', hint: 'Booked or saved, but no completed visit' },
]

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.UTC(+fromIso.slice(0, 4), +fromIso.slice(5, 7) - 1, +fromIso.slice(8, 10))
  const b = Date.UTC(+toIso.slice(0, 4), +toIso.slice(5, 7) - 1, +toIso.slice(8, 10))
  return Math.round((b - a) / 86_400_000)
}

/** Lifetime spend at or above which a client counts as VIP (top 10% of clients with 2+ visits). */
export function vipThreshold(rows: ClientRow[]): number {
  const spends = rows.filter((r) => r.visits >= 2 && r.spend > 0).map((r) => r.spend).sort((a, b) => b - a)
  if (spends.length === 0) return Infinity
  return spends[Math.max(0, Math.ceil(spends.length * 0.1) - 1)]
}

export function segmentsFor(r: ClientRow, today: string, vipMin: number): Set<SegmentKey> {
  const s = new Set<SegmentKey>()
  const since = r.last_visit ? daysBetween(r.last_visit, today) : null
  if (r.first_visit && daysBetween(r.first_visit, today) <= 30) s.add('new')
  if (r.visits >= 3 && since !== null && since <= 90) s.add('regular')
  if (r.visits >= 2 && r.spend >= vipMin) s.add('vip')
  if (r.visits >= 2 && since !== null && since < 90 && !r.upcoming && since > Math.max(45, 2 * (r.avg_gap_days ?? 30))) s.add('at_risk')
  if (since !== null && since >= 90) s.add('lapsed')
  if (r.visits === 1 && since !== null && since >= 30 && !r.upcoming) s.add('one_time')
  if (r.upcoming > 0) s.add('booked')
  if (r.membership || r.package) s.add('members')
  if (r.birthday && r.birthday.slice(5, 7) === today.slice(5, 7)) s.add('birthdays')
  if (r.no_shows >= 2) s.add('no_shows')
  if (r.visits === 0) s.add('never_visited')
  return s
}

export function toCsv(rows: ClientRow[]): string {
  const head = ['Name', 'Phone', 'Email', 'Visits', 'Lifetime spend', 'Average spend', 'First visit', 'Last visit', 'Next appointment', 'Favourite service', 'Membership', 'Package', 'Birthday']
  const esc = (v: unknown) => {
    const t = v === null || v === undefined ? '' : String(v)
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  return [head, ...rows.map((r) => [r.name, r.phone, r.email, r.visits, r.spend, r.avg_ticket, r.first_visit, r.last_visit, r.next_appointment, r.top_service, r.membership, r.package, r.birthday])]
    .map((line) => line.map(esc).join(',')).join('\n')
}

/**
 * A database date ("2026-12-30") as a Date, or null when the browser can't read it. Postgres accepts years like
 * 20262 (a typo in a date box); the browser's date formatter throws on those, which used to break whole pages.
 */
export function readableDate(iso: string | null | undefined): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(d.getTime()) ? null : d
}

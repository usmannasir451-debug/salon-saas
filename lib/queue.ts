// Walk-in queue: shared types and helpers for the check-in page, the tracking page and the Queue screen.
// The database decides everything (order, estimates, who's next); these only format and explain.
import type { BookingPageData } from '@/lib/booking'

export type QueueTicketStatus = 'waiting' | 'called' | 'in_service' | 'done' | 'cancelled' | 'no_show'
/** what the customer sees: waiting → almost (≤15 min) → next → called → in service → done */
export type QueuePhase = 'waiting' | 'almost' | 'next' | QueueTicketStatus

export type CheckinStaff = { id: string; name: string; title: string | null; photo?: string | null; services: string[] | null }
export type CheckinPageData = BookingPageData & {
  branch: { id: string; name: string; address: string | null; phone: string | null; slug: string } | null
  queue: {
    enabled: boolean; bookings: boolean; remote: boolean; open: boolean; grace_minutes: number
    waiting: number; opens: number | null; closes: number | null; now: number | null
  }
  queue_staff: CheckinStaff[]
}

export type AvailabilityStatus = 'now' | 'soon' | 'later' | 'busy' | 'off'
export type StaffAvailability = { staff_id: string; name: string; wait: number | null; status: AvailabilityStatus; waiting: number }
export type Availability = { now: number; duration: number; any_wait: number | null; staff: StaffAvailability[] }

export type JoinResult = { id: string; token: string; number: number; wait: number | null; staff_id: string | null; ahead: number | null }

export type TrackData = {
  number: number; status: QueueTicketStatus; phase: QueuePhase; day: string; joined_at: string; called_at: string | null
  first_name: string; services: string; duration: number; wait: number | null; ahead: number | null
  staff: string | null; staff_photo?: string | null; station?: string | null
  preferred: boolean; missed: number; can_cancel: boolean; branch: string | null
  business: { name: string; logo: string | null; color: string | null; phone: string | null; locale: string; time_format: '12h' | '24h'; grace_minutes: number }
}

export type BoardStaff = {
  id: string; name: string; works_from: number | null; works_until: number | null
  working_now: boolean; serving: boolean; serving_until: number | null; waiting: number
  photo?: string | null; station_id?: string | null
}
export type BoardTicket = {
  id: string; number: number; status: QueueTicketStatus; client_name: string; client_phone: string
  service_ids: string[]; duration: number; preferred_staff_id: string | null; staff_id: string | null
  source: 'online' | 'kiosk' | 'staff'; notes: string | null; missed: number
  joined_at: string; called_at: string | null; started_at: string | null; finished_at: string | null
  appointment_id: string | null; token: string; paid: boolean; station_id?: string | null
  plan_staff_id: string | null; plan_start: number | null; ahead: number | null
}
export type QueueSettings = {
  branch_id: string | null; checkin_enabled: boolean; bookings_enabled: boolean; remote_join: boolean
  grace_minutes: number; missed_moves_back: number; max_missed: number; overrun_minutes: number; max_waiting: number
}
export type Board = {
  now: number | null; today: string; opens: number | null; closes: number | null
  settings: QueueSettings; can_manage: boolean
  staff: BoardStaff[]; tickets: BoardTicket[]; stations?: Station[]
  arrived: { id: string; client_name: string; staff_id: string | null; status: string; time: string; arrived_at: string | null }[]
}

export const QUEUE_ERRORS: Record<string, string> = {
  CHECKIN_OFF: 'Joining the queue online is switched off right now. Please ask at reception.',
  CHECKIN_AT_SALON: 'Please join the queue on the screen at the salon.',
  QUEUE_FULL: 'The queue is full right now. Please try again a little later or ask at reception.',
  RATE_LIMITED: 'Lots of people are joining right now. Please try again in a few minutes.',
  ALREADY_IN_QUEUE: 'This phone number is already in today’s queue. Use the link you were given, or ask at reception.',
  NO_TIME_TODAY: 'Sorry, there isn’t enough time left today for these services. You can book for another day.',
  STAFF_NOT_ELIGIBLE: 'That team member doesn’t do all of these services. Choose someone else or “Anyone”.',
  SERVICES_REQUIRED: 'Please choose at least one service.',
  INVALID_NAME: 'Please enter your name.',
  INVALID_PHONE: 'Please enter a valid phone number.',
  INVALID_EMAIL: 'Please check the email address.',
  BOOKING_UNAVAILABLE: 'This page isn’t available. Please ask at reception.',
  NOT_ALLOWED: 'That isn’t possible any more — the page has been refreshed.',
  NOT_FOUND: 'This ticket no longer exists.',
  ALREADY_CALLED: 'This team member has already called someone. Start or release them first.',
  QUEUE_EMPTY: 'Nobody is waiting for this team member right now.',
  STAFF_REQUIRED: 'Choose who will serve this customer.',
  STAFF_BUSY: 'This team member is already serving someone. Finish that first.',
  BRANCH_NOT_ALLOWED: 'You don’t have access to this location.',
  CHOOSE_LOCATION: 'Choose a location first.',
}

export function queueErrorMessage(raw: string | undefined | null): string {
  if (!raw) return 'Something went wrong. Please try again.'
  if (raw.includes('permission denied')) return 'You don’t have permission to do this.'
  const key = Object.keys(QUEUE_ERRORS).find((k) => raw.includes(k))
  return key ? QUEUE_ERRORS[key] : 'Something went wrong. Please try again.'
}

/** 0 → "Now", 7 → "about 5 min" (rounded up to 5), 75 → "about 1 h 15 min" */
export function formatWait(min: number | null | undefined): string {
  if (min == null) return 'Not today'
  if (min <= 2) return 'Now'
  const r = Math.max(5, Math.ceil(min / 5) * 5)
  if (r < 60) return `about ${r} min`
  const h = Math.floor(r / 60), m = r % 60
  return `about ${h} h${m ? ` ${m} min` : ''}`
}

/** minutes of the day → "2:35 pm" / "14:35" */
export function minutesToTime(min: number, fmt: '12h' | '24h' = '12h'): string {
  const t = ((Math.round(min) % 1440) + 1440) % 1440
  const h = Math.floor(t / 60), m = t % 60
  if (fmt === '24h') return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}

export const PHASE_LABEL: Record<QueuePhase, string> = {
  waiting: 'Waiting',
  almost: 'Almost your turn',
  next: 'You’re next',
  called: 'It’s your turn',
  in_service: 'In service',
  done: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'Missed',
}

export const AVAIL_LABEL: Record<AvailabilityStatus, string> = {
  now: 'Available now',
  soon: 'Free soon',
  later: 'Busy for a while',
  busy: 'With a client',
  off: 'Not available today',
}

/** "Ali Khan" → "Ali K." (what others may see — never the full name or the phone) */
export function shortName(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean)
  if (w.length === 0) return ''
  return w.length > 1 ? `${w[0]} ${w[w.length - 1][0].toUpperCase()}.` : w[0]
}

/** "+92 300 1234567" → "•••• 4567" */
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, '')
  return d.length >= 4 ? `•••• ${d.slice(-4)}` : '••••'
}

/** minutes since an ISO time (for "waiting 12 min") */
export function minutesSince(iso: string | null | undefined, now = Date.now()): number {
  if (!iso) return 0
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000))
}

/** Does this person do every service? (null list = all services) */
export function doesAll(services: string[] | null | undefined, serviceIds: string[]): boolean {
  return !services || serviceIds.every((id) => services.includes(id))
}

/** The link customers use to follow their place in the queue. */
export function trackUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/q/${token}`
}

/** The check-in link for a location. */
export function checkinUrl(origin: string, slug: string, branchSlug: string | null, kiosk = false): string {
  return `${origin.replace(/\/$/, '')}/book/${slug}/${branchSlug ?? 'main'}${kiosk ? '?kiosk=1' : ''}`
}

/** How the board groups the day's tickets. */
export function groupTickets(tickets: BoardTicket[]) {
  return {
    waiting: tickets.filter((t) => t.status === 'waiting'),
    called: tickets.filter((t) => t.status === 'called'),
    serving: tickets.filter((t) => t.status === 'in_service'),
    // finished in the chair but not paid yet: checkout next
    toPay: tickets.filter((t) => t.status === 'done' && t.appointment_id && !t.paid),
    finished: tickets.filter((t) => (t.status === 'done' && (t.paid || !t.appointment_id)) || t.status === 'cancelled' || t.status === 'no_show'),
  }
}

export type Station = { id: string; name: string }

/** A team member's own phone view (my_queue). */
export type MyQueue =
  | { linked: false; can_pick: boolean; staff: { id: string; name: string }[] | null }
  | {
      linked: true; now: number; today: string; time_format: '12h' | '24h'; branch_id: string | null; branches: { id: string; name: string }[]
      me: { id: string; name: string; photo: string | null; station_id: string | null; state: BoardStaff | null }
      stations: Station[]
      mine: { id: string; number: number; status: 'called' | 'in_service'; client_name: string; notes: string | null; services: string
              duration: number; called_at: string | null; started_at: string | null; missed: number }[]
      next: { id: string; number: number; client_name: string; services: string; for_me: boolean; duration: number
              joined_at: string; planned_me: boolean; start: number | null }[]
      waiting_total: number
      appointments: { id: string; time: string; client_name: string; status: string; services: string | null }[]
      done_today: number
    }

/** What the TV screen shows (queue_display). Short names only. */
export type DisplayData = {
  business: { name: string; logo: string | null; color: string | null; time_format: '12h' | '24h'; locale: string }
  branch: string | null
  join: { slug: string; branch: string } | null
  now: number
  serving: { number: number; name: string; status: 'called' | 'in_service'; staff: string | null; photo?: string | null; station: string | null; since: string | null }[]
  next: { number: number; name: string; wait: number | null }[]
  waiting: number
}

/** Who to point a called customer to: "Chair 3 · Maya", or just the name. */
export function whereLabel(station: string | null | undefined, staff: string | null | undefined): string {
  return [station, staff].filter(Boolean).join(' · ')
}

/** The TV screen link for a location. */
export function displayUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/display/${token}`
}

/** Poster sizes: a full A4 sheet, an A5 window card, or an A6 counter card. */
export type PosterSize = 'a4' | 'a5' | 'a6'
export const POSTER_SIZES: { key: PosterSize; label: string; hint: string }[] = [
  { key: 'a4', label: 'A4 poster', hint: 'Door or wall' },
  { key: 'a5', label: 'A5 card', hint: 'Window or mirror' },
  { key: 'a6', label: 'A6 counter card', hint: 'Reception desk' },
]
export type PosterData = {
  name: string; logo: string | null; color: string | null; slug: string | null
  checkin_enabled: boolean; remote_join: boolean
  branch: { name: string; slug: string; address: string | null } | null; branch_slug: string
}

/** queue_report */
export type QueueReport = {
  from: string; to: string; money: boolean; today: string
  format: { currency: string; locale: string; time_format: '12h' | '24h' }
  totals: {
    joined: number; served: number; in_progress: number; no_show: number; left: number; removed: number; day_ended: number
    missed_once: number; asked_for_someone: number; avg_wait: number | null; median_wait: number | null
    within_15: number; with_wait: number; avg_service: number | null; paid: number; sales: number | null
  }
  sources: Partial<Record<'online' | 'kiosk' | 'staff', number>>
  days: { day: string; joined: number; served: number; avg_wait: number | null }[]
  hours: { hour: number; joined: number; avg_wait: number | null }[]
  staff: { id: string; name: string; served: number; asked_for: number; avg_service: number | null; avg_wait: number | null; sales: number | null }[]
  services: { id: string; name: string; count: number }[]
}

/** 7 of 20 → "35%" (blank when there's nothing to compare) */
export function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—'
}

/** 12.4 → "12 min", 75 → "1 h 15 min", null → "—" */
export function formatMinutes(min: number | null | undefined): string {
  if (min == null) return '—'
  const m = Math.round(min)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

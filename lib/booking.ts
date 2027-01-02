/**
 * Shared types + helpers for the public online booking page.
 * Data comes from the booking_page / booking_slots / booking_create RPCs
 * (see supabase/migrations/20261129_online_booking.sql).
 */
import type { DepositInfo } from './deposits'
export type BookingBusiness = {
  name: string
  logo: string | null
  color: string | null
  currency: string
  locale: string
  timezone: string
  time_format: '12h' | '24h'
  week_starts_on: number
  phone: string | null
  address: string | null
  note: string | null
  auto_confirm: boolean
  require_email: boolean
  max_days: number
  today: string // YYYY-MM-DD in the salon's time zone
  /** salon prices services by stylist level */
  level_pricing?: boolean
  /** clients can join a waitlist when no time suits them */
  waitlist?: boolean
  /** clients may cancel/move online until this many hours before (null = call the salon) */
  change_hours?: number | null
  /** booking page options (23 Dec update; missing = shown / optional) */
  show_prices?: boolean
  show_durations?: boolean
  /** optional = clients may pick or say "anyone"; required = must pick; hidden = always assigned */
  staff_choice?: 'optional' | 'required' | 'hidden'
  /** terms clients must accept to book (null = none) */
  policy?: string | null
  notes_enabled?: boolean
  /** "VAT" when the listed prices include it (31 Dec update); null = nothing to say */
  tax_note?: string | null
  /** ask whether the client wants offers and news by email (the salon uses campaigns) */
  ask_marketing?: boolean
  /** the salon reminds clients by text: say so next to the phone number */
  texts?: 'sms' | 'whatsapp' | null
}
export type BookingService = { id: string; name: string; duration: number; price: number; description?: string | null; category_id?: string | null }
export type BookingStaff = {
  id: string; name: string; title: string | null; level_id?: string | null; level?: string | null
  /** photo when the owner shows staff photos to customers */
  photo?: string | null
  /** services they do; null/missing = every service */
  services?: string[] | null
  /** locations they work at; null/missing = every location */
  branch_ids?: string[] | null
}
export type BookingBranch = { id: string; name: string; address: string | null }
export type BookingHours = { branch_id: string | null; weekday: number; opens: string; closes: string }
export type BookingPageData = {
  /** the salon's booking website design + memberships/packages/deals (1 Jan 2027 update; missing = default design) */
  site?: import('./booking-site').SitePayload & { country?: string | null }
  business: BookingBusiness
  branches: BookingBranch[]
  services: BookingService[]
  staff: BookingStaff[]
  hours: BookingHours[]
  categories?: { id: string; name: string }[]
  /** the salon asks for money when booking online (null = no) */
  deposit?: DepositInfo | null
  level_prices?: { service_id: string; level_id: string; price: number }[]
  questions?: { id: string; service_id: string; label: string; kind: 'single' | 'multi'; required: boolean;
    choices: { id: string; label: string; price_delta: number; duration_delta: number }[] }[]
}
export type BookingResult = { id: string; status: 'confirmed' | 'pending'; staff_name: string | null; services: string; date: string; time: string; total?: number | null; manage_url?: string | null; forms?: string[] }

/** One person's part of a booking: their services, starting `offset` minutes after the booking starts. */
export type PlanPart = { staff_id: string; service_ids: string[]; offset: number; duration: number }

/** Does this person do this service, at this location? */
export function staffDoesOnline(p: BookingStaff, serviceId: string, branchId: string | null): boolean {
  return (!p.services || p.services.includes(serviceId)) && (!branchId || !p.branch_ids || p.branch_ids.length === 0 || p.branch_ids.includes(branchId))
}

/** "10:00" + 75 → "11:15" */
export function addTime(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(':').map(Number)
  const t = h * 60 + m + minutes
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

export const BOOKING_ERRORS: Record<string, string> = {
  SLOT_TAKEN: 'Sorry — that time was just taken. Please pick another time.',
  TOO_MANY_BOOKINGS: 'You already have several upcoming bookings here. Please contact the business to book more.',
  RATE_LIMITED: 'This business is receiving a lot of bookings right now. Please try again in a few minutes.',
  INVALID_NAME: 'Please enter your full name.',
  INVALID_PHONE: 'Please enter a valid phone number.',
  INVALID_EMAIL: 'Please enter a valid email address.',
  EMAIL_REQUIRED: 'Please enter your email address.',
  BOOKING_UNAVAILABLE: 'Online booking is not available for this business right now.',
  OPTIONS_REQUIRED: 'Please answer the questions for your services.',
  STAFF_REQUIRED: 'Please choose a team member for each service.',
  POLICY_REQUIRED: 'Please accept the booking policy to continue.',
  DEPOSIT_REQUIRED: 'This business now asks for a deposit. Please refresh the page and try again.',
  PAYMENT_BLOCKED: 'Too many cards were declined. Please contact the business to book.',
  PAYMENT_UNAVAILABLE: 'The payment page couldn’t be opened. Please try again in a few minutes or contact the business.',
}

export function bookingErrorMessage(raw: string | undefined | null): string {
  if (!raw) return 'Something went wrong. Please try again.'
  const key = Object.keys(BOOKING_ERRORS).find((k) => raw.includes(k))
  return key ? BOOKING_ERRORS[key] : 'Something went wrong. Please try again.'
}

/** Reserved words that can't be used as a booking link. */
export const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'book', 'booking', 'billing', 'support', 'help', 'login', 'signup', 'snipforce',
  'pricing', 'demo', 'about', 'contact', 'settings', 'dashboard', 'www', 'mail', 'test',
])

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$/.test(slug) && !RESERVED_SLUGS.has(slug)
}

/** Hours that apply to a location: its own rows if it has any, otherwise the business defaults. */
export function hoursFor(hours: BookingHours[], branchId: string | null): BookingHours[] {
  const own = branchId ? hours.filter((h) => h.branch_id === branchId) : []
  return own.length ? own : hours.filter((h) => h.branch_id === null)
}

/** "YYYY-MM-DD" + n days, without time-zone drift. */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  return dt.toISOString().slice(0, 10)
}

export function weekdayOf(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export function formatTime(hhmm: string, fmt: '12h' | '24h'): string {
  const [h, m] = hhmm.split(':').map(Number)
  if (fmt === '24h') return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  const suffix = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${suffix}`
}

export function formatDateLong(iso: string, locale = 'en-US'): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)))
}

export function formatPrice(n: number, currency: string, locale = 'en-US'): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', maximumFractionDigits: n % 1 === 0 ? 0 : 2 }).format(n)
  } catch {
    return `${currency} ${n}`
  }
}

export function formatDuration(min: number): string {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} hr ${m} min` : `${h} hr`
}

/** Calendar file so clients can add the appointment to their phone calendar. */
export function buildIcs(opts: { title: string; date: string; time: string; durationMin: number; location?: string | null; description?: string }): string {
  const [y, mo, d] = opts.date.split('-').map(Number)
  const [h, mi] = opts.time.split(':').map(Number)
  const start = new Date(Date.UTC(y, mo - 1, d, h, mi))
  const end = new Date(start.getTime() + opts.durationMin * 60000)
  // floating local time (no Z): the appointment is at that wall-clock time wherever the salon is
  const fmt = (dt: Date) => dt.toISOString().replace(/[-:]/g, '').slice(0, 15)
  const esc = (s: string) => s.replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n')
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SnipForce//Booking//EN', 'BEGIN:VEVENT',
    `UID:${fmt(start)}-${Math.random().toString(36).slice(2)}@snip-force.com`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART:${fmt(start)}`, `DTEND:${fmt(end)}`,
    `SUMMARY:${esc(opts.title)}`,
    opts.location ? `LOCATION:${esc(opts.location)}` : '',
    opts.description ? `DESCRIPTION:${esc(opts.description)}` : '',
    'END:VEVENT', 'END:VCALENDAR',
  ].filter(Boolean).join('\r\n')
}

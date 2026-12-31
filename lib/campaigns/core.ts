/**
 * Email campaigns: who gets them and what they say. Pure and unit-tested.
 * Groups use the same rules as the Clients page (segmentsFor). The database checks consent again before anything is queued.
 */
import { SEGMENTS, daysBetween, segmentsFor, vipThreshold, type ClientRow, type SegmentKey } from '@/lib/clients'
import { emailLayout, escapeHtml } from '@/lib/email-layout'

export type CampaignKind = 'broadcast' | 'birthday' | 'win_back'
export type CampaignStatus = 'draft' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'paused' | 'active'
export type AudienceRule = 'opted_in' | 'not_opted_out'
export type Audience = { segment?: SegmentKey | 'all'; service_id?: string }
export type CampaignPerson = Pick<ClientRow, 'key' | 'name' | 'phone' | 'email' | 'birthday' | 'first_visit' | 'last_visit' | 'visits' | 'spend' | 'avg_ticket' | 'avg_gap_days' | 'no_shows' | 'upcoming' | 'service_ids' | 'membership' | 'package'>
  & { consent: 'yes' | 'no' | null; emailable: boolean; last_campaign: string | null }
export type CampaignResults = { sent: number; waiting: number; failed: number; unsubscribed: number; returned: number }
export type Campaign = {
  id: string; kind: CampaignKind; name: string; subject: string; body: string; book_button: boolean; audience: Audience; days_before: number; inactive_days: number
  status: CampaignStatus; scheduled_at: string | null; finished_at: string | null; left_out: number; created_at: string; results: CampaignResults
}
export type CampaignsOverview = {
  salon: { name: string | null; has_address: boolean; booking: boolean; timezone: string; locale: string; today: string }
  settings: { audience_rule: AudienceRule; ask_on_booking: boolean; saved: boolean }
  can_set_rule: boolean; limit: number; used: number; campaigns: Campaign[]
}

/** Clients overdue for longer than this after the win-back day get no automatic email, so switching it on never mails years of old clients. */
export const WIN_BACK_WINDOW_DAYS = 30
/** Days during which a client who just got a campaign isn't sent the automatic win-back email. */
export const QUIET_DAYS = 7
/** A birthday email that couldn't go out on its day is still sent up to this many days later. */
export const BIRTHDAY_GRACE_DAYS = 2

export const mayEmail = (p: CampaignPerson, rule: AudienceRule) => p.emailable && (rule === 'opted_in' ? p.consent === 'yes' : p.consent !== 'no')

const asRow = (p: CampaignPerson) => p as unknown as ClientRow

/** The clients in a group, before consent. */
export function inAudience(people: CampaignPerson[], a: Audience, today: string): CampaignPerson[] {
  const vip = vipThreshold(people.map(asRow))
  return people.filter((p) => (!a.segment || a.segment === 'all' || segmentsFor(asRow(p), today, vip).has(a.segment)) && (!a.service_id || (p.service_ids ?? []).includes(a.service_id)))
}

/** Who a one-off email goes to: one per email address, and how many of the group are left out and why. */
export function audienceCount(people: CampaignPerson[], a: Audience, today: string, rule: AudienceRule) {
  const group = inAudience(people, a, today)
  const list: CampaignPerson[] = []
  const seen = new Set<string>()
  let noEmail = 0, saidNo = 0, notAsked = 0
  for (const p of group) {
    if (!p.emailable) noEmail++
    else if (p.consent === 'no') saidNo++
    else if (!mayEmail(p, rule)) notAsked++
    else if (!seen.has(p.email!.trim().toLowerCase())) { seen.add(p.email!.trim().toLowerCase()); list.push(p) }
  }
  return { group: group.length, list, noEmail, saidNo, notAsked }
}

function addDays(iso: string, n: number) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
/** This birthday in a given year; 29 February becomes 28 February when there isn't one. */
function birthdayIn(birthday: string, year: number): string {
  const md = birthday.slice(5, 10)
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return `${year}-${md === '02-29' && !leap ? '02-28' : md}`
}
/** The birthday this email is for, if today is the day to send it (or up to two days late); otherwise null. */
export function birthdayDue(birthday: string | null, today: string, daysBefore: number): string | null {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return null
  const y = Number(today.slice(0, 4))
  for (const year of [y - 1, y, y + 1]) {
    const b = birthdayIn(birthday, year)
    const late = daysBetween(addDays(b, -daysBefore), today)
    if (late >= 0 && late <= BIRTHDAY_GRACE_DAYS) return b
  }
  return null
}
export function winBackDue(p: CampaignPerson, today: string, inactiveDays: number): boolean {
  if (!p.last_visit || p.upcoming > 0) return false
  if (p.last_campaign && daysBetween(p.last_campaign, today) < QUIET_DAYS) return false
  const since = daysBetween(p.last_visit, today)
  return since >= inactiveDays && since < inactiveDays + WIN_BACK_WINDOW_DAYS
}

export type Queued = { email: string; name: string; key: string; dedupe: string }
type Due = { id: string; kind: CampaignKind; audience: Audience; days_before: number; inactive_days: number; today: string; rule: AudienceRule }

/** Who to list for a campaign that's due. `dedupe` is what stops the same email going to the same client twice. */
export function peopleFor(c: Due, people: CampaignPerson[]): Queued[] {
  const q = (p: CampaignPerson, dedupe: string): Queued => ({ email: p.email!.trim().toLowerCase(), name: p.name, key: p.key, dedupe })
  if (c.kind === 'broadcast') return audienceCount(people, c.audience ?? {}, c.today, c.rule).list.map((p) => q(p, `c:${c.id}:${p.email!.trim().toLowerCase()}`))
  const ok = people.filter((p) => mayEmail(p, c.rule))
  if (c.kind === 'birthday') return ok.flatMap((p) => { const b = birthdayDue(p.birthday, c.today, c.days_before); return b ? [q(p, `b:${p.key}:${b.slice(0, 4)}`)] : [] })
  return ok.filter((p) => winBackDue(p, c.today, c.inactive_days)).map((p) => q(p, `w:${p.key}:${p.last_visit}`))
}

// ─── The email ──────────────────────────────────────────────────────────────
/** {first_name} and {salon}; an unknown first name reads naturally instead of leaving a gap. */
export function fillIn(text: string, v: { name: string | null; salon: string }): string {
  const first = (v.name ?? '').trim().split(/\s+/)[0] || 'there'
  return text.replace(/\{\s*first_name\s*\}/gi, () => first).replace(/\{\s*salon\s*\}/gi, () => v.salon)
}
export type CampaignEmail = {
  subject: string; body: string; book_button: boolean; name: string | null; salon_name: string; salon_logo: string | null
  salon_address: string | null; salon_phone: string | null; booking_slug: string | null; unsubscribe_url: string; site: string
}
export function buildCampaignEmail(e: CampaignEmail): { subject: string; html: string; text: string } {
  const v = { name: e.name, salon: e.salon_name }
  const subject = fillIn(e.subject, v), body = fillIn(e.body, v)
  const book = e.book_button && e.booking_slug ? `${e.site}/book/${encodeURIComponent(e.booking_slug)}` : null
  const from = [e.salon_name, e.salon_address, e.salon_phone].filter(Boolean).join(' · ')
  const link = (s: string) => s.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:#3c3591">${u}</a>`)
  const html = emailLayout(subject,
    `${body.split(/\n{2,}/).map((p) => `<p style="font-size:15px;line-height:1.55;margin:0 0 14px">${link(escapeHtml(p.trim())).replace(/\n/g, '<br/>')}</p>`).join('')}
     ${book ? `<p style="margin:20px 0 4px"><a href="${book}" style="display:inline-block;background:#1f1d4f;color:#fff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px">Book now</a></p>` : ''}
     <p style="font-size:12px;line-height:1.5;color:#6c6b86;margin:26px 0 0;padding-top:14px;border-top:1px solid #efeef5">You’re getting this because you’re a client of ${escapeHtml(e.salon_name)}.
       <a href="${escapeHtml(e.unsubscribe_url)}" style="color:#6c6b86">Unsubscribe</a><br/>${escapeHtml(from)}</p>`,
    { name: e.salon_name, logo: e.salon_logo })
  const text = `${body}${book ? `\n\nBook now: ${book}` : ''}\n\n—\n${from}\nUnsubscribe: ${e.unsubscribe_url}`
  return { subject, html, text }
}

// ─── Wording ────────────────────────────────────────────────────────────────
export const AUDIENCES: { key: SegmentKey | 'all'; label: string; hint: string }[] = [
  { key: 'all', label: 'All clients', hint: 'Everyone in your client list' },
  ...SEGMENTS,
]
export const audienceLabel = (a: Audience | null | undefined) => AUDIENCES.find((x) => x.key === (a?.segment ?? 'all'))?.label ?? 'All clients'

export const STATUS_LABEL: Record<CampaignStatus, string> = { draft: 'Draft', scheduled: 'Scheduled', sending: 'Sending', sent: 'Sent', cancelled: 'Stopped', paused: 'Off', active: 'On' }

export type Draft = { id?: string; kind: CampaignKind; subject: string; body: string; book_button: boolean; audience: Audience; days_before: number; inactive_days: number }
export const STARTER: Record<CampaignKind, Draft> = {
  broadcast: { kind: 'broadcast', subject: '', body: '', book_button: true, audience: { segment: 'all' }, days_before: 0, inactive_days: 60 },
  birthday: { kind: 'birthday', subject: 'Happy birthday, {first_name}', body: 'Hi {first_name},\n\nHappy birthday from everyone at {salon}. We’d love to celebrate with you: come in this month for a treat.\n\nSee you soon,\n{salon}', book_button: true, audience: {}, days_before: 3, inactive_days: 60 },
  win_back: { kind: 'win_back', subject: 'We’d love to see you again, {first_name}', body: 'Hi {first_name},\n\nIt’s been a while since your last visit to {salon}, and we’d love to see you again.\n\nPick a time that suits you and we’ll take care of the rest.\n\n{salon}', book_button: true, audience: {}, days_before: 0, inactive_days: 60 },
}

export function draftProblem(d: Draft): string | null {
  if (!d.subject.trim()) return 'Write a subject'
  if (d.subject.trim().length > 150) return 'Keep the subject under 150 characters'
  if (!d.body.trim()) return 'Write the message'
  if (d.body.trim().length > 5000) return 'Keep the message under 5,000 characters'
  const odd = `${d.subject} ${d.body}`.match(/\{[^}]*\}/g)?.find((x) => !/^\{\s*(first_name|salon)\s*\}$/i.test(x))
  if (odd) return `${odd} isn’t something we can fill in. Use {first_name} or {salon}`
  if (d.kind === 'birthday' && !(d.days_before >= 0 && d.days_before <= 21)) return 'Send it 0 to 21 days before the birthday'
  if (d.kind === 'win_back' && !(d.inactive_days >= 14 && d.inactive_days <= 730)) return 'Choose between 14 and 730 days'
  return null
}

const ERRORS: Record<string, string> = {
  NOT_ALLOWED: 'Your role can’t send campaigns. It needs the permission and access to every location.',
  OWNER_ONLY: 'Only the owner can change who may be emailed.',
  ADDRESS_REQUIRED: 'Add your salon’s address in Settings first. Marketing emails must show it.',
  ALREADY_SENT: 'This email has already been sent or scheduled.',
  INVALID_TIME: 'Choose a time in the future, within a year.',
  INVALID_CAMPAIGN: 'Something in the email isn’t complete.',
  NOT_FOUND: 'This email is no longer there.',
  CLIENT_NOT_FOUND: 'Save this client’s details first.',
  CLIENT_UNSUBSCRIBED: 'This client unsubscribed themselves, so “Not asked” isn’t possible.',
}
export function campaignError(message: string | null | undefined): string {
  const code = Object.keys(ERRORS).sort((a, b) => b.length - a.length).find((k) => (message ?? '').includes(k))
  if (code) return ERRORS[code]
  if (/campaign|client_marketing|schema cache/i.test(message ?? '')) return 'Campaigns need the latest database update (20261231h_campaigns.sql).'
  return 'Something went wrong. Please try again.'
}

import crypto from 'node:crypto'
import { phoneKey } from '../phone'
import { formatTime } from '../booking'
import { COUNTRIES } from '../region'

export type TextChannel = 'sms' | 'whatsapp'
export type DueText = {
  id: string; phone: string; channel: TextChannel; client_name: string | null; date: string; time: string; token: string | null
  salon: string | null; country: string | null; locale: string | null; time_format: string | null
}

const dialCode = (country: string | null | undefined) => COUNTRIES.find((r) => r.code === country)?.phonePrefix.replace(/\D/g, '') || null

/** Full international number, digits only ("447911123456"), or null when we can't be sure of the country. */
export function internationalDigits(phone: string | null | undefined, country: string | null | undefined): string | null {
  const key = phoneKey(phone)
  if (!key) return null
  const raw = (phone ?? '').trim()
  const digits = raw.replace(/\D/g, '')
  const cc = dialCode(country)
  let out: string | null = null
  if (/^\(?\+/.test(raw) && !digits.startsWith('0')) out = digits
  else if (/^00[1-9]/.test(digits) && digits.length >= 11) out = digits.slice(2)
  else if (cc) out = cc + key
  // "+44 (0)7911 …": the 0 in brackets isn't dialled
  if (out && /^\(?\+/.test(raw) && out.endsWith(key) && out.slice(0, -key.length).endsWith('0')) out = out.slice(0, -key.length).replace(/0+$/, '') + key
  return out && out.length >= 9 && out.length <= 15 ? out : null
}

/** SMS only goes to numbers in the salon's own country: foreign numbers can cost many times more. */
export function smsAllowed(digits: string, country: string | null | undefined): boolean {
  const cc = dialCode(country)
  return !!cc && digits.startsWith(cc)
}

export function shortWhen(d: Pick<DueText, 'date' | 'time' | 'locale' | 'time_format'>): string {
  const [y, m, day] = d.date.split('-').map(Number)
  let date: string
  try { date = new Intl.DateTimeFormat(d.locale ?? 'en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, day))) }
  catch { date = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, day))) }
  // unusual spaces would turn a one-part SMS into two
  return `${date} ${formatTime(d.time.slice(0, 5), d.time_format === '24h' ? '24h' : '12h')}`.replace(/[\u00a0\u202f\u2009]/g, ' ')
}

const oneLine = (s: string | null, max: number, fallback: string) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || fallback

/** Plain characters only, so it fits in one SMS part (160 characters) for most salons. */
export function smsBody(d: DueText, site: string): string {
  const salon = oneLine(d.salon, 30, 'Your salon').replace(/[‘’]/g, "'")
  const link = d.token ? ` Change or cancel: ${site}/my-booking/${d.token}` : ''
  return `${salon}: see you ${shortWhen(d)}.${link} STOP to opt out`
}

/** Values for the approved WhatsApp template: 1 first name, 2 salon, 3 when, 4 the booking's private code (button link). None may be empty. */
export function whatsappVariables(d: DueText): Record<string, string> {
  return { '1': oneLine((d.client_name ?? '').trim().split(/\s+/)[0], 40, 'there'), '2': oneLine(d.salon, 60, 'your salon'), '3': shortWhen(d), '4': d.token ?? '' }
}

/** Twilio signs its calls: HMAC-SHA1 over the exact address, then every field sorted by name. */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params).sort().reduce((s, k) => s + k + params[k], url)
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64')
}
export function twilioSignatureOk(authToken: string, url: string, params: Record<string, string>, header: string | null): boolean {
  const a = Buffer.from(header ?? ''), b = Buffer.from(twilioSignature(authToken, url, params))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** What Twilio reports → what we keep. Null = nothing new. */
export function textStatus(s: string | null | undefined): 'sent' | 'delivered' | 'read' | 'undelivered' | 'failed' | null {
  switch (s) {
    case 'sent': case 'delivered': case 'read': case 'undelivered': case 'failed': return s
    case 'canceled': return 'failed'
    default: return null
  }
}

/** STOP / START replies. Only the whole message counts, so "please don't stop" isn't an opt-out. */
export function optKeyword(body: string | null | undefined): 'stop' | 'start' | null {
  const w = (body ?? '').trim().replace(/[.!]+$/, '').toUpperCase()
  if (['STOP', 'UNSUBSCRIBE', 'END', 'QUIT', 'STOPALL', 'REVOKE', 'OPTOUT', 'CANCEL', 'توقف', 'إيقاف'].includes(w)) return 'stop'
  if (['START', 'UNSTOP'].includes(w)) return 'start'
  return null
}

import crypto from 'node:crypto'

/** The client app's pure helpers (no Next.js imports, so they can be unit-tested). */
export type Named = { name: string; n: number }
export type AppUpcoming = {
  token: string; date: string; time: string; status: string; services: string; staff: string | null; branch: string | null; address: string | null
  duration: number; total: number | null; can_change: boolean; forms: { name: string; token: string }[]
}
export type AppVisit = {
  kind: 'sale' | 'appointment'; id: string; date: string; amount: number | null; refunded: boolean; staff: string | null; staff_id: string | null; branch: string | null; branch_id: string | null
  services: string[]; products: string[]; again: string[]; receipt: string | null; rating: number | null; can_rate: boolean
}
export type AppData = {
  business: { name: string; logo: string | null; phone: string | null; address: string | null; country: string | null; currency: string; locale: string; time_format: '12h' | '24h'; today: string; now: string; booking: boolean; reviews: boolean }
  me: { id: string; name: string; phone: string; email: string | null; birthday: string | null; limited: boolean; marketing: 'yes' | 'no' | null; others: { id: string; name: string }[] }
  upcoming: AppUpcoming[]
  visits: AppVisit[]
  loyalty: { balance: number; earn_pct: number | null } | null
  wallet: { balance: number; entries: { kind: string; amount: number; at: string }[] } | null
  memberships: { name: string; status: string; renews: string | null; discount: number | null; left: Named[] }[]
  packages: { name: string; expires: string | null; left: Named[] }[]
}
export type AppBrand = { slug: string; name: string; logo: string | null; phone: string | null; locale: string; booking: boolean }

export const cleanSlug = (s: string): string | null => { const v = s.trim().toLowerCase(); return /^[a-z0-9][a-z0-9-]{1,59}$/.test(v) ? v : null }
/** One cookie per salon: a client can have several salons' apps on one phone. */
export const cookieName = (slug: string) => `sf_my_${slug}`
export const newToken = () => crypto.randomBytes(32).toString('base64url')
export const isToken = (t: string | null | undefined): t is string => !!t && /^[A-Za-z0-9_-]{43}$/.test(t)
export const isLinkToken = (t: string) => /^[0-9a-f]{64}$/.test(t)
export const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex')
export const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
/** Six digits are easy to guess from a plain hash, so this one also needs the server's secret. */
export const hashCode = (slug: string, email: string, code: string, secret: string) =>
  crypto.createHmac('sha256', `client-app-code:${secret}`).update(`${slug}|${email.trim().toLowerCase()}|${code.replace(/\D/g, '')}`).digest('hex')

/** "iPhone" or "Android phone": what the salon sees in the list of signed-in devices. */
export function deviceName(ua: string | null): string {
  const s = ua ?? ''
  if (/iPhone/.test(s)) return 'iPhone'
  if (/iPad/.test(s)) return 'iPad'
  if (/Android/.test(s)) return /Mobile/.test(s) ? 'Android phone' : 'Android tablet'
  return /Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows computer' : 'Browser'
}

/** Notifications only ever go to the browsers' own push services, never to an address somebody made up. */
export function pushEndpointOk(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 1000) return false
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !u.port && !u.username
      && (u.hostname === 'fcm.googleapis.com' || u.hostname === 'updates.push.services.mozilla.com' || u.hostname === 'web.push.apple.com' || u.hostname.endsWith('.push.apple.com') || u.hostname.endsWith('.notify.windows.com'))
  } catch { return false }
}

/** The booking page with the same services, person and place already chosen. */
export function againUrl(slug: string, v: Pick<AppVisit, 'again' | 'staff_id' | 'branch_id'>): string {
  const q = new URLSearchParams({ services: v.again.join(',') })
  if (v.staff_id) q.set('staff', v.staff_id)
  if (v.branch_id) q.set('location', v.branch_id)
  return `/book/${slug}?${q}`
}

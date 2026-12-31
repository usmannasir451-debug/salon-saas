import crypto from 'node:crypto'

/** The parts of the Stripe connection that need no network. Pure — unit-tested. */

const ZERO = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
const THREE = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND'])
// ISK and UGX have no cents, but Stripe wants them written as if they had (5 ISK = 500)
const digits = (currency: string) => (ZERO.has(currency.toUpperCase()) ? 0 : THREE.has(currency.toUpperCase()) ? 3 : 2)

/** Stripe counts in the smallest unit of the currency. */
export const toMinor = (amount: number, currency: string) => Math.round(Number((amount * 10 ** digits(currency)).toFixed(3)))
export const fromMinor = (minor: number, currency: string) => minor / 10 ** digits(currency)

/** Stripe reads nested values as a[b][0]=c. */
export function formEncode(params: Record<string, unknown>): URLSearchParams {
  const out = new URLSearchParams()
  const walk = (key: string, v: unknown) => {
    if (v === undefined || v === null) return
    if (Array.isArray(v)) v.forEach((x, i) => walk(`${key}[${i}]`, x))
    else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(`${key}[${k}]`, x)
    else out.set(key, String(v))
  }
  for (const [k, v] of Object.entries(params)) walk(k, v)
  return out
}

/** Is this message really from Stripe, unchanged, and sent within the last five minutes? */
export function stripeSignatureOk(secret: string, body: string, header: string | null, nowSeconds = Math.floor(Date.now() / 1000), tolerance = 300): boolean {
  if (!secret || !header || header.length > 2000) return false
  const parts = header.split(',').map((p) => p.trim().split('=') as [string, string])
  const t = parts.find(([k]) => k === 't')?.[1]
  if (!t || !/^\d{9,12}$/.test(t) || Math.abs(nowSeconds - Number(t)) > tolerance) return false
  const want = crypto.createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest()
  return parts.some(([k, v]) => {
    if (k !== 'v1' || !/^[0-9a-f]{64}$/i.test(v ?? '')) return false
    return crypto.timingSafeEqual(Buffer.from(v, 'hex'), want)
  })
}

/** The salon's name on the client's bank statement, so they recognise the payment. */
export function statementSuffix(name: string): string | undefined {
  const clean = name.normalize('NFKD').replace(/[^A-Za-z0-9 .&-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 14).trim()
  return /[A-Za-z]/.test(clean) && clean.length >= 2 ? clean : undefined
}

/** Recognises a returning visitor for the limits without keeping their address. */
export const visitorHash = (secret: string, ip: string) => crypto.createHmac('sha256', secret).update(`visitor:${ip}`).digest('hex').slice(0, 40)

export const isLiveKey = (key: string) => /^(sk|rk)_live_/.test(key)

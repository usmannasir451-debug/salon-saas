import 'server-only'
import { formEncode, isLiveKey } from './core'

/**
 * A small Stripe client: no SDK, one pinned version, so an update at Stripe can't change what we send or read.
 * STRIPE_SECRET_KEY should be a restricted key (SETUP.md §43). It never leaves the server.
 */
const VERSION = '2026-12-16.endive'

const key = () => process.env.STRIPE_SECRET_KEY || ''
export const paymentsConfigured = () => /^(sk|rk)_(live|test)_/.test(key()) && !!process.env.STRIPE_WEBHOOK_SECRET
export const stripeLive = () => isLiveKey(key())

// only a computer talking to itself may replace Stripe (automatic checks)
const host = () => (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(process.env.STRIPE_API_HOST ?? '') ? process.env.STRIPE_API_HOST! : 'https://api.stripe.com')
/** Is this an address Stripe may send people to? */
export const stripePage = (url: string | null | undefined): url is string => !!url && (/^https:\/\/([a-z0-9-]+\.)*stripe\.com\//.test(url) || url.startsWith(`${host()}/`))

export type StripeAnswer<T> =
  | { ok: true; data: T }
  /** unsure = no clear answer, it may or may not have happened: try again with the same idempotency key */
  | { ok: false; unsure: boolean; code: string; message: string }

export async function stripe<T>(method: 'GET' | 'POST', path: string, params: Record<string, unknown> = {}, idempotencyKey?: string): Promise<StripeAnswer<T>> {
  if (!key()) return { ok: false, unsure: false, code: 'not_configured', message: 'Stripe is not set up' }
  const form = formEncode(params)
  try {
    const res = await fetch(`${host()}/v1/${path}${method === 'GET' && form.size ? `?${form}` : ''}`, {
      method, body: method === 'POST' ? form : undefined, signal: AbortSignal.timeout(20_000), cache: 'no-store',
      headers: { Authorization: `Bearer ${key()}`, 'Stripe-Version': VERSION, ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
    })
    const json = (await res.json().catch(() => null)) as (T & { error?: { code?: string; type?: string; message?: string } }) | null
    if (res.ok && json) return { ok: true, data: json }
    const e = json?.error
    // wrong key, too many requests, the same key still being worked on, or Stripe is down: not a "no"
    const unsure = !json || res.status === 401 || res.status === 403 || res.status === 409 || res.status === 429 || res.status >= 500
    if (unsure) console.error('[stripe]', method, path.split('/')[0], res.status, e?.code ?? e?.type ?? '')
    return { ok: false, unsure, code: e?.code ?? e?.type ?? String(res.status), message: e?.message ?? `Stripe error ${res.status}` }
  } catch (err) {
    console.error('[stripe]', method, path.split('/')[0], err instanceof Error ? err.name : 'failed')
    return { ok: false, unsure: true, code: 'no_answer', message: 'No answer from Stripe' }
  }
}

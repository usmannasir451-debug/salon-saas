import { isClientLang } from '@/lib/client-i18n'
import { after, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createAdminClient } from '@/lib/supabase/admin'
import { emailConfigured, sendEmail } from '@/lib/email'
import { codeEmail } from '@/lib/client-app/email'
import { cleanSlug, cookieName, deviceName, hashCode, hashToken, isLinkToken, newCode, newToken, pushEndpointOk } from '@/lib/client-app/core'
import { sessionHash } from '@/lib/client-app/server'

/** Everything a client does in the salon's app. The database decides what this phone may see or change. */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// A first brake per server. The limits that count are in the database.
const recent = new Map<string, number[]>()
function tooMany(key: string, max: number, ms = 600_000) {
  const now = Date.now(), hits = (recent.get(key) ?? []).filter((t) => now - t < ms)
  if (recent.size > 5000) recent.clear()
  recent.set(key, [...hits, now])
  return hits.length >= max
}
const fail = (code: string, status = 400) => NextResponse.json({ error: code }, { status })

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const slug = cleanSlug((await params).slug)
  if (!slug) return fail('NOT_FOUND', 404)
  // only our own pages may call this (a form on another site can't send JSON)
  const from = request.headers.get('sec-fetch-site')
  if (!request.headers.get('content-type')?.includes('application/json') || (from && from !== 'same-origin')) return fail('NOT_ALLOWED', 403)
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const str = (k: string, max = 300) => (typeof b[k] === 'string' ? (b[k] as string).trim().slice(0, max) : '')
  const action = str('action', 20)
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown'
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret) return fail('UNAVAILABLE', 503)
  const admin = createAdminClient()
  const email = str('email', 254).toLowerCase()

  async function sendCode(session: string | null) {
    if (!emailConfigured()) return fail('UNAVAILABLE', 503)
    if (tooMany(`code:${ip}`, 10)) return fail('TOO_MANY', 429)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail('INVALID_EMAIL')
    const code = newCode()
    const { data, error } = await admin.rpc('client_app_code', { p_slug: slug, p_email: email, p_code_hash: hashCode(slug!, email, code, secret!), p_session: session })
    if (error) return failed(error.message)
    const r = data as { send: boolean; email: string; salon: string; logo: string | null; reply_to: string | null } | null
    if (!r) return fail('NOT_FOUND', 404)
    // sent after the answer has gone out, so the answer and its timing don't show whether we know this address
    if (r.send) after(async () => {
      const res = await sendEmail({ to: r.email, fromName: r.salon, replyTo: r.reply_to ?? undefined, ...codeEmail(code, r.salon, r.logo, isClientLang(b.lang) ? b.lang : 'en') })
      if (res.error) console.error('[client app] code email', res.error)
    })
    return NextResponse.json({ ok: true })
  }
  function failed(message: string) {
    const code = ['SIGNED_OUT', 'NOT_ALLOWED', 'ALREADY_RATED', 'INVALID_BIRTHDAY', 'NO_EMAIL'].find((c) => message.includes(c))
    if (!code) console.error('[client app]', action, message)
    return fail(code ?? 'UNKNOWN', code === 'SIGNED_OUT' ? 401 : code ? 400 : 500)
  }
  async function signIn(fn: 'client_app_verify' | 'client_app_connect', args: Record<string, unknown>, wrong: string) {
    const token = newToken()
    const { data, error } = await admin.rpc(fn, { p_slug: slug, ...args, p_token_hash: hashToken(token), p_device: deviceName(request.headers.get('user-agent')) })
    if (error) return failed(error.message)
    if (data !== true) return fail(wrong)
    ;(await cookies()).set(cookieName(slug!), token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 400 * 86400 })
    return NextResponse.json({ ok: true })
  }

  if (action === 'code') return sendCode(null)
  if (action === 'verify') {
    if (tooMany(`try:${ip}`, 30)) return fail('TOO_MANY', 429)
    return signIn('client_app_verify', { p_email: email, p_code_hash: hashCode(slug, email, str('code', 12), secret) }, 'CODE_WRONG')
  }
  if (action === 'connect') {
    if (tooMany(`try:${ip}`, 30)) return fail('TOO_MANY', 429)
    return isLinkToken(str('token', 64)) ? signIn('client_app_connect', { p_link_hash: hashToken(str('token', 64)) }, 'LINK_USED') : fail('LINK_USED')
  }

  const session = await sessionHash(slug)
  if (!session) return fail('SIGNED_OUT', 401)
  if (tooMany(`act:${session}`, 120)) return fail('TOO_MANY', 429)
  if (action === 'email_code') return sendCode(session)
  if (action === 'email_set') {
    const { data, error } = await admin.rpc('client_app_email_set', { p_slug: slug, p_token_hash: session, p_email: email, p_code_hash: hashCode(slug, email, str('code', 12), secret) })
    return error ? failed(error.message) : data === true ? NextResponse.json({ ok: true }) : fail('CODE_WRONG')
  }

  let p: Record<string, unknown> = {}
  if (action === 'switch') { if (!uuid.test(str('client'))) return fail('NOT_ALLOWED'); p = { client: str('client') } }
  else if (action === 'marketing') p = { on: b.on === true }
  else if (action === 'birthday') { if (str('birthday') && !/^\d{4}-\d{2}-\d{2}$/.test(str('birthday'))) return fail('INVALID_BIRTHDAY'); p = { birthday: str('birthday') } }
  else if (action === 'rate') {
    if (!uuid.test(str('id')) || !Number.isInteger(b.rating)) return fail('NOT_ALLOWED')
    p = { kind: str('kind') === 'sale' ? 'sale' : 'appointment', id: str('id'), rating: b.rating, comment: str('comment', 500) }
  } else if (action === 'push_on') {
    const key = str('p256dh', 200), auth = str('auth', 60)
    if (!pushEndpointOk(b.endpoint) || Buffer.from(key, 'base64url').length !== 65 || Buffer.from(auth, 'base64url').length !== 16) return fail('NOT_ALLOWED')
    p = { endpoint: b.endpoint, p256dh: key, auth, lang: isClientLang(b.lang) ? b.lang : 'en' }
  } else if (action !== 'push_off' && action !== 'signout') return fail('NOT_ALLOWED')

  const { error } = await admin.rpc('client_app_act', { p_slug: slug, p_token_hash: session, p_action: action, p })
  if (action === 'signout') (await cookies()).delete(cookieName(slug))
  if (error && action !== 'signout') return failed(error.message)
  return NextResponse.json({ ok: true })
}

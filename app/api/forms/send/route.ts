import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailConfigured, emailLayout, escapeHtml, sendEmail } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { formPath } from '@/lib/forms'
import { emailText } from '@/lib/client-words'
import { boldLine, brandText } from '@/lib/client-emails'

/** POST { id, email? }: emails a client the link to a waiting form. The database checks who may send it. */
export const runtime = 'nodejs'

const recent = new Map<string, number[]>()   // 60 emails an hour per person

export async function POST(request: Request) {
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })
  if (!emailConfigured()) return NextResponse.json({ error: 'Email isn’t set up yet. Copy the link instead.' }, { status: 503 })
  const { id, email } = (await request.json().catch(() => ({}))) as { id?: string; email?: string }
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Invalid form' }, { status: 400 })

  const now = Date.now()
  const hits = (recent.get(user.id) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 60) return NextResponse.json({ error: 'Too many emails in the last hour. Please wait a little.' }, { status: 429 })

  const { data, error } = await sb.rpc('form_send_info', { p_id: id })
  if (error || !data) return NextResponse.json({ error: 'This form can’t be sent. It may already be signed.' }, { status: 404 })
  const d = data as { token: string; form: string; client_name: string; email: string | null; salon_name: string; salon_logo: string | null; salon_email: string | null; locale?: string | null; lang?: string | null }
  const to = (email ?? '').trim() || d.email || ''
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to) || to.length > 254) return NextResponse.json({ error: 'Enter the client’s email address' }, { status: 400 })
  recent.set(user.id, [...hits, now])

  const L = emailText(d.lang, d.locale), { t } = L
  const res = await sendEmail({
    to, fromName: d.salon_name, replyTo: d.salon_email ?? undefined,
    subject: t('A form to fill in before your visit to {salon}', { salon: d.salon_name }),
    html: emailLayout(t('A form to fill in before your visit'),
      `<p>${escapeHtml(t('Hi {name},', { name: d.client_name.split(' ')[0] }))}</p>
       <p>${boldLine(L, 'Please fill in {form} before your visit to {salon}. It takes a couple of minutes.', { form: d.form }, { salon: d.salon_name })}</p>
       <p style="margin:18px 0 0"><a href="${siteUrl()}${formPath(d.token)}" style="display:inline-block;background:#1f1d4f;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:10px">${escapeHtml(t('Open the form'))}</a></p>
       <p style="font-size:13px;color:#6c6b86;margin-top:18px">${escapeHtml(t('This link is private to you. Questions? Reply to this email.'))}</p>`,
      { name: d.salon_name, logo: d.salon_logo, text: brandText(L) }),
  })
  if (res.error) return NextResponse.json({ error: 'The email couldn’t be sent. Copy the link instead.' }, { status: 502 })
  await sb.rpc('form_send_info', { p_id: id, p_mark: true })
  return NextResponse.json({ ok: true, email: to })
}

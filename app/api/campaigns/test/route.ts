import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailConfigured, sendEmail } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { buildCampaignEmail, campaignError } from '@/lib/campaigns/core'

export const runtime = 'nodejs'
const recent = new Map<string, number[]>()   // 20 tests an hour per person

/** POST { subject, body, book_button }: sends the campaign to the signed-in person's own address, nobody else. */
export async function POST(request: Request) {
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user?.email) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })
  if (!emailConfigured()) return NextResponse.json({ error: 'Email isn’t set up yet.' }, { status: 503 })
  const { error } = await sb.rpc('campaigns_overview')
  if (error) return NextResponse.json({ error: campaignError(error.message) }, { status: 403 })
  const now = Date.now()
  const hits = (recent.get(user.id) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 20) return NextResponse.json({ error: 'Too many tests in the last hour.' }, { status: 429 })
  recent.set(user.id, [...hits, now])

  const b = (await request.json().catch(() => ({}))) as { subject?: string; body?: string; book_button?: boolean }
  const subject = String(b.subject ?? '').trim().slice(0, 150), body = String(b.body ?? '').trim().slice(0, 5000)
  if (!subject || !body) return NextResponse.json({ error: 'Write the subject and the message first' }, { status: 400 })
  const { data: owner } = await sb.rpc('get_effective_owner_id')
  const { data: p } = await sb.from('profiles').select('salon_name, salon_logo_url, salon_address, salon_phone, email, booking_enabled, booking_slug').eq('id', owner).single()
  const salon = p?.salon_name ?? 'Your salon'
  const mail = buildCampaignEmail({ subject, body, book_button: b.book_button !== false, name: 'Alex', salon_name: salon, salon_logo: p?.salon_logo_url ?? null, salon_address: p?.salon_address ?? null,
    salon_phone: p?.salon_phone ?? null, booking_slug: p?.booking_enabled ? p.booking_slug : null, unsubscribe_url: `${siteUrl()}/unsubscribe/offers/test`, site: siteUrl() })
  const res = await sendEmail({ to: user.email, fromName: salon, replyTo: p?.email ?? undefined, marketing: true, ...mail, subject: `[Test] ${mail.subject}` })
  return res.error ? NextResponse.json({ error: 'The test couldn’t be sent. Please try again.' }, { status: 502 }) : NextResponse.json({ ok: true, email: user.email })
}

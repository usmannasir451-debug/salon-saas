import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { emailConfigured, sendEmail } from '@/lib/email'
import { siteUrl } from '@/lib/billing/stripe'
import { buildReportEmail, type ReportData } from '@/lib/notify/report'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const recent = new Map<string, number[]>()   // light per-instance limit: 5 samples an hour per salon

/** Settings → Notifications → "Send me a sample report": yesterday's daily report, sent now to one of the salon's addresses. */
export async function POST(req: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })
  if (!emailConfigured()) return NextResponse.json({ error: 'Email isn’t set up on this server yet (RESEND_API_KEY).' }, { status: 503 })
  const body = await req.json().catch(() => ({})) as { to?: string }
  const to = (body.to ?? '').trim().toLowerCase()

  const admin = createAdminClient()
  // owners only, and only to an address the salon has listed (or its signup email)
  const { data: prof } = await admin.from('profiles').select('id, email, salon_name, salon_logo_url, salon_currency, locale, salon_timezone').eq('id', user.id).single()
  if (!prof || (await admin.from('salon_members').select('id').eq('member_user_id', user.id).eq('status', 'active').limit(1)).data?.length) {
    return NextResponse.json({ error: 'Only the salon owner can do this.' }, { status: 403 })
  }
  const { data: listed } = await admin.from('notification_recipients').select('email').eq('owner_id', user.id)
  const allowed = new Set([...(listed ?? []).map((r: { email: string }) => r.email.toLowerCase()), (prof.email ?? '').toLowerCase()])
  if (!to || !allowed.has(to)) return NextResponse.json({ error: 'Send samples to an address on your list (save it first).' }, { status: 400 })

  const now = Date.now()
  const hits = (recent.get(user.id) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 5) return NextResponse.json({ error: 'That’s a lot of samples this hour — try again later.' }, { status: 429 })
  recent.set(user.id, [...hits, now])

  const today = new Date(new Date().toLocaleString('en-US', { timeZone: prof.salon_timezone || 'UTC' }))
  const y = new Date(today); y.setDate(y.getDate() - 1)
  const day = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`
  const { data, error } = await admin.rpc('report_data', { p_owner: user.id, p_from: day, p_to: day })
  if (error || !data) return NextResponse.json({ error: /report_data/.test(error?.message ?? '') ? 'Run the 20 Dec database update first.' : 'Couldn’t build the report.' }, { status: 500 })
  const { data: settings } = await admin.from('notification_settings').select('report_sections').eq('owner_id', user.id).maybeSingle()
  const mail = buildReportEmail('daily', data as ReportData, {
    salonName: prof.salon_name || 'Your salon', logo: prof.salon_logo_url, currency: prof.salon_currency || 'USD', locale: prof.locale || 'en-US',
    appUrl: siteUrl(), sections: (settings as { report_sections?: string[] } | null)?.report_sections,
  })
  const res = await sendEmail({ to, subject: `[Sample] ${mail.subject}`, html: mail.html, text: mail.text, fromName: `${prof.salon_name || 'SnipForce'} via SnipForce` })
  if (res.error) return NextResponse.json({ error: `The email service said: ${res.error}` }, { status: 502 })
  return NextResponse.json({ ok: true })
}

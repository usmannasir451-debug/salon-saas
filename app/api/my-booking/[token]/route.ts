import { NextResponse } from 'next/server'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { sendEmail, emailLayout, escapeHtml, detailsTable } from '@/lib/email'
import { formatDateLong, formatTime } from '@/lib/booking'
import { siteUrl } from '@/lib/billing/stripe'

/** The client's confirm / cancel / reschedule from their "manage my booking" link. */
export const runtime = 'nodejs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const recent = new Map<string, number[]>()   // 10 actions an hour per link

type Result = { action: string; client_name: string; client_email: string | null; salon_name: string; salon_email: string | null; salon_logo: string | null
  old_date: string; old_time: string; date: string; time: string; services: string; locale: string; time_format: '12h' | '24h' }

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!uuid.test(token)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const now = Date.now()
  const hits = (recent.get(token) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 10) return NextResponse.json({ error: 'Too many changes — please call the salon.' }, { status: 429 })
  recent.set(token, [...hits, now])

  const b = (await request.json().catch(() => ({}))) as { action?: string; date?: string | null; time?: string | null }
  const action = b.action
  if (action !== 'confirm' && action !== 'cancel' && action !== 'reschedule') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  if (action === 'reschedule' && (!/^\d{4}-\d{2}-\d{2}$/.test(b.date ?? '') || !/^\d{2}:\d{2}$/.test(b.time ?? ''))) {
    return NextResponse.json({ error: 'Pick a day and a time', code: 'SLOT_TAKEN' }, { status: 400 })
  }

  const sb = createSbClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { data, error } = await sb.rpc('manage_booking_act', {
    p_token: token, p_action: action,
    p_date: action === 'reschedule' ? b.date : null, p_time: action === 'reschedule' ? `${b.time}:00` : null,
  })
  if (error) {
    const code = ['TOO_LATE', 'SLOT_TAKEN', 'NOT_ALLOWED', 'NOT_FOUND'].find((c) => error.message.includes(c))
    return NextResponse.json({ error: code ? undefined : 'Something went wrong', code }, { status: code === 'NOT_FOUND' ? 404 : 409 })
  }
  const r = data as Result

  // emails (best effort): the client gets a record, the salon is told
  if (action !== 'confirm') {
    const when = `${formatDateLong(r.date, r.locale)}, ${formatTime(r.time, r.time_format)}`
    const before = `${formatDateLong(r.old_date, r.locale)}, ${formatTime(r.old_time, r.time_format)}`
    const brand = { name: r.salon_name, logo: r.salon_logo }
    const link = `${siteUrl()}/my-booking/${token}`
    const tasks: Promise<unknown>[] = []
    if (r.client_email) {
      tasks.push(sendEmail({
        to: r.client_email, fromName: r.salon_name,
        subject: action === 'cancel' ? `Appointment cancelled — ${r.salon_name}` : `Appointment moved — ${r.salon_name}, ${when}`,
        html: emailLayout(action === 'cancel' ? 'Your appointment is cancelled' : 'Your appointment has been moved',
          `<p>Hi ${escapeHtml(r.client_name.split(' ')[0])},</p>
           ${action === 'cancel'
             ? `<p>Your appointment on <strong>${escapeHtml(before)}</strong> is cancelled. We hope to see you another time.</p>`
             : `${detailsTable([['New time', when], ['Was', before], ['Services', r.services]])}<p><a href="${link}">View or change your appointment</a></p>`}`,
          brand),
      }))
    }
    if (r.salon_email) {
      tasks.push(sendEmail({
        to: r.salon_email,
        subject: action === 'cancel' ? `Cancelled online: ${r.client_name}, ${before}` : `Moved online: ${r.client_name} → ${when}`,
        html: emailLayout(action === 'cancel' ? 'A client cancelled online' : 'A client moved their appointment',
          detailsTable(action === 'cancel'
            ? [['Client', r.client_name], ['Was booked', before], ['Services', r.services]]
            : [['Client', r.client_name], ['New time', when], ['Was', before], ['Services', r.services]])),
      }))
    }
    await Promise.allSettled(tasks)
  }
  return NextResponse.json({ ok: true })
}

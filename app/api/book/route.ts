import { NextResponse } from 'next/server'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { BOOKING_ERRORS, bookingErrorMessage, formatDateLong, formatTime } from '@/lib/booking'
import { sendEmail, emailLayout, detailsTable, escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/billing/stripe'

/**
 * POST — create an online booking. The booking itself is created by the
 * booking_create database function (validates, locks, re-checks the slot);
 * this route adds the confirmation emails.
 */
export async function POST(request: Request) {
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>
  if (b.website) return NextResponse.json({ error: 'Something went wrong.' }, { status: 400 }) // honeypot

  const str = (k: string, max = 200) => String(b[k] ?? '').trim().slice(0, max)
  const serviceIds = Array.isArray(b.serviceIds) ? (b.serviceIds as unknown[]).map(String).slice(0, 10) : []
  const uuid = /^[0-9a-f-]{36}$/i
  if (!serviceIds.length || !serviceIds.every((s) => uuid.test(s))) return NextResponse.json({ error: 'Please choose a service.' }, { status: 400 })
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str('date')) || !/^\d{2}:\d{2}$/.test(str('time'))) return NextResponse.json({ error: 'Please choose a time.' }, { status: 400 })

  const anon = createSbClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { data, error } = await anon.rpc('booking_create', {
    p_slug: str('slug', 60),
    p_branch_id: uuid.test(str('branchId')) ? str('branchId') : null,
    p_service_ids: serviceIds,
    p_staff_id: uuid.test(str('staffId')) ? str('staffId') : null,
    p_date: str('date'),
    p_time: str('time'),
    p_name: str('name', 120),
    p_phone: str('phone', 30),
    p_email: str('email', 254),
    p_notes: str('notes', 1000),
  })

  if (error) {
    const code = Object.keys(BOOKING_ERRORS).find((k) => error.message.includes(k)) ?? 'UNKNOWN'
    if (code === 'UNKNOWN') console.error('[api/book]', error.message)
    return NextResponse.json({ error: bookingErrorMessage(error.message), code }, { status: code === 'SLOT_TAKEN' ? 409 : 400 })
  }

  const booking = data as { id: string; status: string; staff_name: string | null; services: string; date: string; time: string; owner_id: string }

  // Emails (best effort — the booking is already saved)
  try {
    const admin = createAdminClient()
    const { data: biz } = await admin
      .from('profiles')
      .select('email, salon_name, salon_phone, salon_address, locale, time_format')
      .eq('id', booking.owner_id)
      .single()
    const when = `${formatDateLong(booking.date, biz?.locale ?? 'en-US')} at ${formatTime(booking.time, (biz?.time_format as '12h' | '24h') ?? '12h')}`
    const name = biz?.salon_name ?? 'the salon'
    const email = str('email', 254)

    const jobs: Promise<unknown>[] = []
    if (email) {
      jobs.push(sendEmail({
        to: email,
        subject: booking.status === 'confirmed' ? `Booking confirmed — ${name}, ${when}` : `Booking request received — ${name}`,
        replyTo: biz?.email ?? undefined,
        html: emailLayout(
          booking.status === 'confirmed' ? 'Your appointment is confirmed' : 'We’ve received your booking request',
          `<p>Hi ${escapeHtml(str('name', 120).split(' ')[0])},</p>
           <p>${booking.status === 'confirmed' ? `You’re booked at <strong>${escapeHtml(name)}</strong>.` : `${escapeHtml(name)} will confirm your appointment shortly.`}</p>
           ${detailsTable([['When', when], ['Services', booking.services], ['With', booking.staff_name], ['Where', biz?.salon_address], ['Phone', biz?.salon_phone]])}
           <p style="font-size:13px;color:#64748b;margin-top:16px">Need to change or cancel? Reply to this email or call ${escapeHtml(biz?.salon_phone ?? 'the salon')}.</p>`,
        ),
      }))
    }
    if (biz?.email) {
      jobs.push(sendEmail({
        to: biz.email,
        subject: `${booking.status === 'confirmed' ? 'New online booking' : 'Booking request to confirm'}: ${str('name', 120)}, ${when}`,
        replyTo: email || undefined,
        html: emailLayout(booking.status === 'confirmed' ? 'New online booking' : 'Online booking waiting for your confirmation',
          `${detailsTable([['Client', str('name', 120)], ['Phone', str('phone', 30)], ['Email', email], ['When', when], ['Services', booking.services], ['With', booking.staff_name], ['Notes', str('notes', 1000)]])}
           <p style="margin-top:16px"><a href="${siteUrl()}/appointments" style="color:#0b5cd6">Open appointments →</a></p>`),
      }))
    }
    await Promise.allSettled(jobs)
  } catch (e) {
    console.error('[api/book] email failed', e)
  }

  return NextResponse.json({ booking: { id: booking.id, status: booking.status, staff_name: booking.staff_name, services: booking.services, date: booking.date, time: booking.time } })
}

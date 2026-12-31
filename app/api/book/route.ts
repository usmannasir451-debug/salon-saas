import { NextResponse } from 'next/server'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { BOOKING_ERRORS, bookingErrorMessage, formatDateLong, formatPrice, formatTime } from '@/lib/booking'
import { sendEmail, emailLayout, detailsTable, escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { formsBlock, manageButton, waitingForms } from '@/lib/reminders'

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

  // answers to service questions: { serviceId: { questionId: [choiceId] } } — ids only, validated again in the database
  let answers: Record<string, Record<string, string[]>> | null = null
  if (b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers)) {
    answers = {}
    for (const [sid, qs] of Object.entries(b.answers as Record<string, unknown>).slice(0, 10)) {
      if (!uuid.test(sid) || !qs || typeof qs !== 'object' || Array.isArray(qs)) continue
      const clean: Record<string, string[]> = {}
      for (const [qid, ids] of Object.entries(qs as Record<string, unknown>).slice(0, 20)) {
        if (uuid.test(qid) && Array.isArray(ids)) clean[qid] = ids.map(String).filter((x) => uuid.test(x)).slice(0, 20)
      }
      if (Object.keys(clean).length) answers[sid] = clean
    }
    if (!Object.keys(answers).length) answers = null
  }

  // a person per service (lined up with serviceIds; null = anyone)
  let staffIds: (string | null)[] | null = null
  if (Array.isArray(b.staffIds) && (b.staffIds as unknown[]).length === serviceIds.length) {
    staffIds = (b.staffIds as unknown[]).map((x) => (typeof x === 'string' && uuid.test(x) ? x : null))
    if (staffIds.every((x) => x === null)) staffIds = null
  }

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
    ...(answers ? { p_answers: answers } : {}),
    ...(staffIds ? { p_staff_ids: staffIds } : {}),
    ...(b.policyOk === true ? { p_policy_ok: true } : {}),
  })

  if (error) {
    const code = Object.keys(BOOKING_ERRORS).find((k) => error.message.includes(k)) ?? 'UNKNOWN'
    if (code === 'UNKNOWN') console.error('[api/book]', error.message)
    return NextResponse.json({ error: bookingErrorMessage(error.message), code }, { status: code === 'SLOT_TAKEN' ? 409 : 400 })
  }
  if (!data) {
    return NextResponse.json({ error: bookingErrorMessage(null) }, { status: 400 })
  }

  const booking = data as { id: string; status: string; staff_name: string | null; services: string; date: string; time: string; owner_id: string
    total?: number | null; customizations?: { question: string; answer: string }[] | null }

  // the client's private link to confirm, move or cancel
  let manageToken: string | null = null
  try {
    const { data: t } = await createAdminClient().from('appointments').select('manage_token').eq('id', booking.id).single()
    manageToken = (t as { manage_token?: string | null } | null)?.manage_token ?? null
  } catch { /* column missing before the 4 Dec update */ }

  // the client asked for offers and news by email
  if (b.marketing === true && manageToken) {
    try { await createAdminClient().rpc('booking_marketing_yes', { p_token: manageToken }) } catch { /* the booking matters more */ }
  }

  // consultation or consent forms this booking needs
  const forms = await waitingForms(anon, manageToken)

  // Emails (best effort — the booking is already saved)
  try {
    const admin = createAdminClient()
    const { data: biz } = await admin
      .from('profiles')
      .select('email, salon_name, salon_phone, salon_address, locale, time_format, salon_currency, salon_logo_url')
      .eq('id', booking.owner_id)
      .single()
    const when = `${formatDateLong(booking.date, biz?.locale ?? 'en-US')} at ${formatTime(booking.time, (biz?.time_format as '12h' | '24h') ?? '12h')}`
    const name = biz?.salon_name ?? 'the salon'
    const email = str('email', 254)
    const total = booking.total != null && Number(booking.total) > 0 ? formatPrice(Number(booking.total), biz?.salon_currency ?? 'USD', biz?.locale ?? 'en-US') : null
    const options = (booking.customizations ?? []).map((c) => `${c.question}: ${c.answer}`).join('; ') || null
    const brand = { name, logo: biz?.salon_logo_url ?? null }

    const jobs: Promise<unknown>[] = []
    if (email) {
      jobs.push(sendEmail({
        to: email,
        fromName: name,
        subject: booking.status === 'confirmed' ? `Booking confirmed — ${name}, ${when}` : `Booking request received — ${name}`,
        replyTo: biz?.email ?? undefined,
        html: emailLayout(
          booking.status === 'confirmed' ? 'Your appointment is confirmed' : 'We’ve received your booking request',
          `<p>Hi ${escapeHtml(str('name', 120).split(' ')[0])},</p>
           <p>${booking.status === 'confirmed' ? `You’re booked at <strong>${escapeHtml(name)}</strong>.` : `${escapeHtml(name)} will confirm your appointment shortly.`}</p>
           ${detailsTable([['When', when], ['Services', booking.services], ['Options', options], ['With', booking.staff_name], ['Price', total], ['Where', biz?.salon_address], ['Phone', biz?.salon_phone]])}
           ${formsBlock(forms, manageToken)}
           ${manageToken ? manageButton(manageToken) : ''}
           <p style="font-size:13px;color:#6c6b86;margin-top:16px">${manageToken ? 'Or reply' : 'Need to change or cancel? Reply'} to this email or call ${escapeHtml(biz?.salon_phone ?? 'the salon')}.</p>`,
          brand,
        ),
      }))
    }
    if (biz?.email) {
      jobs.push(sendEmail({
        to: biz.email,
        subject: `${booking.status === 'confirmed' ? 'New online booking' : 'Booking request to confirm'}: ${str('name', 120)}, ${when}`,
        replyTo: email || undefined,
        html: emailLayout(booking.status === 'confirmed' ? 'New online booking' : 'Online booking waiting for your confirmation',
          `${detailsTable([['Client', str('name', 120)], ['Phone', str('phone', 30)], ['Email', email], ['When', when], ['Services', booking.services], ['Options', options], ['With', booking.staff_name], ['Price', total], ['Notes', str('notes', 1000)]])}
           <p style="margin-top:16px"><a href="${siteUrl()}/appointments" style="color:#3c3591">Open appointments →</a></p>`),
      }))
    }
    await Promise.allSettled(jobs)
  } catch (e) {
    console.error('[api/book] email failed', e)
  }

  return NextResponse.json({ booking: { id: booking.id, status: booking.status, staff_name: booking.staff_name, services: booking.services, date: booking.date, time: booking.time, total: booking.total ?? null, manage_url: manageToken ? `/my-booking/${manageToken}` : null, forms: forms.map((f) => f.name) } })
}

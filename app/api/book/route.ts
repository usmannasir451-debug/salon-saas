import { NextResponse } from 'next/server'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { BOOKING_ERRORS, bookingErrorMessage } from '@/lib/booking'
import { sendBookingEmails } from '@/lib/booking-emails'
import { isClientLang } from '@/lib/client-i18n'
import { waitingForms } from '@/lib/reminders'
import { paymentsConfigured, stripeLive } from '@/lib/stripe/api'
import { visitorHash } from '@/lib/stripe/core'
import { closeSessions, openCheckout, type Hold } from '@/lib/stripe/payments'

/**
 * POST — create an online booking. The booking itself is created by the
 * booking_create database function (validates, locks, re-checks the slot);
 * this route adds the confirmation emails. At a salon that asks for a deposit the booking is only held
 * (booking_hold) and the client is sent to Stripe's page to pay.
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
  const uid = (k: string) => (uuid.test(str(k)) ? str(k) : null)
  // does this salon ask for a deposit? (missing before the 31 Dec database update: no)
  const { data: deposit } = await anon.rpc('booking_deposit_info', { p_slug: str('slug', 60) })
  const held = !!deposit && paymentsConfigured()
  if (deposit && !held) {
    console.error('[api/book] this salon asks for deposits but Stripe is not set up')
    return NextResponse.json({ error: bookingErrorMessage('PAYMENT_UNAVAILABLE'), code: 'PAYMENT_UNAVAILABLE' }, { status: 503 })
  }

  const { data, error } = held
    ? await createAdminClient().rpc('booking_hold', { p: {
        slug: str('slug', 60), branch_id: uid('branchId'), service_ids: serviceIds, staff_id: uid('staffId'), date: str('date'), time: str('time'),
        name: str('name', 120), phone: str('phone', 30), email: str('email', 254), notes: str('notes', 1000), answers, staff_ids: staffIds, policy_ok: b.policyOk === true,
        ip_hash: visitorHash(process.env.STRIPE_WEBHOOK_SECRET!, request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown'), livemode: stripeLive(),
      } })
    : await anon.rpc('booking_create', {
        p_slug: str('slug', 60),
        p_branch_id: uid('branchId'),
        p_service_ids: serviceIds,
        p_staff_id: uid('staffId'),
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
    total?: number | null; customizations?: { question: string; answer: string }[] | null
    manage_token?: string; payment?: Hold; old_sessions?: string[] }

  // the client's private link to confirm, move or cancel
  let manageToken: string | null = null
  try {
    const { data: t } = await createAdminClient().from('appointments').select('manage_token').eq('id', booking.id).single()
    manageToken = (t as { manage_token?: string | null } | null)?.manage_token ?? null
  } catch { /* column missing before the 4 Dec update */ }

  // the emails about this booking come in the language it was made in
  const lang = isClientLang(b.lang) ? b.lang : null
  if (lang && booking.id) {
    try {
      const admin = createAdminClient()
      const { data: g } = await admin.from('appointments').update({ client_lang: lang }).eq('id', booking.id).select('group_id').maybeSingle()
      if (g?.group_id) await admin.from('appointments').update({ client_lang: lang }).eq('user_id', booking.owner_id).eq('group_id', g.group_id)
    } catch { /* only the language of the emails */ }
  }

  // the client asked for offers and news by email
  if (b.marketing === true && manageToken) {
    try { await createAdminClient().rpc('booking_marketing_yes', { p_token: manageToken }) } catch { /* the booking matters more */ }
  }

  // money first: the time is held while the client pays on Stripe's page. The emails follow once it is paid.
  if (booking.payment && booking.manage_token) {
    const admin = createAdminClient()
    if (booking.old_sessions?.length) await closeSessions(booking.old_sessions)
    const { data: biz } = await admin.from('profiles').select('salon_name').eq('id', booking.owner_id).single()
    const url = await openCheckout(admin, booking.payment, { salon: biz?.salon_name ?? 'your salon', services: booking.services, total: Number(booking.total ?? 0), email: str('email', 254) || null, manageToken: booking.manage_token, lang })
    if (!url) {
      await admin.rpc('online_payment_release', { p_id: booking.payment.id, p_note: 'The payment page could not be opened' })
      return NextResponse.json({ error: bookingErrorMessage('PAYMENT_UNAVAILABLE'), code: 'PAYMENT_UNAVAILABLE' }, { status: 503 })
    }
    return NextResponse.json({ pay_url: url })
  }

  // consultation or consent forms this booking needs
  const forms = await waitingForms(anon, manageToken)

  // Emails (best effort — the booking is already saved)
  try {
    await sendBookingEmails(createAdminClient(), {
      ...booking, name: str('name', 120), phone: str('phone', 30), email: str('email', 254) || null, notes: str('notes', 1000) || null, total: booking.total ?? null, manageToken, forms, lang,
    })
  } catch (e) {
    console.error('[api/book] email failed', e)
  }

  return NextResponse.json({ booking: { id: booking.id, status: booking.status, staff_name: booking.staff_name, services: booking.services, date: booking.date, time: booking.time, total: booking.total ?? null, manage_url: manageToken ? `/my-booking/${manageToken}` : null, forms: forms.map((f) => f.name) } })
}

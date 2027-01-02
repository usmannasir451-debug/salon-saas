import 'server-only'
import type { ClientLang } from '@/lib/client-i18n'
import { emailText, serverText } from '@/lib/client-words'
import { boldLine, brandText } from '@/lib/client-emails'
import { bookingLangs } from '@/lib/reminders'
import type { SupabaseClient } from '@supabase/supabase-js'
import { adminEmails } from '@/lib/auth/admin'
import { sendPaidBookingEmails } from '@/lib/booking-emails'
import { formatPrice } from '@/lib/booking'
import { detailsTable, emailLayout, escapeHtml, sendEmail } from '@/lib/email'
import { siteUrl } from '@/lib/site'
import { paymentsConfigured, stripe, stripeLive, stripePage } from './api'
import { fromMinor, statementSuffix, toMinor } from './core'

type Session = {
  id: string; url: string | null; status: 'open' | 'complete' | 'expired'; payment_status: 'paid' | 'unpaid' | 'no_payment_required'
  amount_total: number; currency: string; livemode: boolean
  payment_intent: null | { id: string; latest_charge: null | { id: string; outcome?: { risk_level?: string } | null; payment_method_details?: { card?: { brand?: string; last4?: string; fingerprint?: string } } } }
}

export type Hold = { id: string; amount: number; currency: string; refund_hours: number }

/** Stripe's own page for one booking. Card details never touch our site. Returns its address, or null when Stripe couldn't make one. */
export async function openCheckout(admin: SupabaseClient, hold: Hold, b: { salon: string; services: string; total: number; email: string | null; manageToken: string; lang?: ClientLang | null }): Promise<string | null> {
  const page = `${siteUrl()}/my-booking/${b.manageToken}`
  const full = hold.amount >= b.total
  const suffix = statementSuffix(b.salon)
  const L = serverText(b.lang ?? 'en'), { t } = L
  const terms = hold.refund_hours > 0
    ? t('Cancel at least {hours} before your visit and you get this money back. After that the salon keeps it.', { hours: L.hours(hold.refund_hours) })
    : t('Cancel before your visit starts and you get this money back.')
  const s = await stripe<Session>('POST', 'checkout/sessions', {
    mode: 'payment',
    // cards only (Apple Pay and Google Pay are cards): the money is certain, and the bank checks who is paying
    allowed_payment_method_types: ['card'],
    wallet_options: { link: { display: 'never' } },
    payment_method_options: { card: { request_three_d_secure: 'any' } },
    line_items: [{ quantity: 1, price_data: { currency: hold.currency.toLowerCase(), unit_amount: toMinor(hold.amount, hold.currency),
      product_data: { name: (full ? t('Booking at {salon}', { salon: b.salon }) : t('Deposit at {salon}', { salon: b.salon })).slice(0, 200), description: b.services.slice(0, 300) || undefined } } }],
    customer_email: b.email || undefined,
    client_reference_id: hold.id,
    metadata: { payment_id: hold.id },
    payment_intent_data: { metadata: { payment_id: hold.id }, description: `${full ? 'Booking' : 'Deposit'}: ${b.salon}`.slice(0, 300), statement_descriptor_suffix: suffix },
    // Stripe follows the browser's language when we don't know the client's
    locale: b.lang ?? 'auto',
    custom_text: { submit: { message: terms } },
    submit_type: 'book',
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
    success_url: `${page}?paid=1`,
    cancel_url: page,
  }, `checkout-${hold.id}`)
  if (!s.ok || !stripePage(s.data.url)) { console.error('[payments] no checkout page', s.ok ? 'no address' : s.code); return null }
  const { error } = await admin.rpc('online_payment_session', { p_id: hold.id, p_session: s.data.id, p_url: s.data.url })
  if (error) { console.error('[payments] session not saved', error.message); await closeSessions([s.data.id]); return null }
  return s.data.url
}

/** Ends unfinished payment pages, so nobody pays for a time that is gone. A page that was already paid stays paid. */
export async function closeSessions(ids: (string | null | undefined)[]) {
  await Promise.all(ids.filter(Boolean).map((id) => stripe('POST', `checkout/sessions/${encodeURIComponent(id!)}/expire`)))
}

/**
 * Asks Stripe what happened with a payment and brings the booking in line. Safe to call any number of times, from the
 * webhook, from the client's return and from the clean-up job: only the first call that sees the money sends emails.
 */
export async function settle(admin: SupabaseClient, paymentId: string): Promise<'paid' | 'late' | 'already' | 'waiting' | 'expired' | 'unknown'> {
  const { data: o } = await admin.from('online_payments').select('id, owner_id, appointment_id, status, paid_at, currency, stripe_session, client_email, client_name, amount').eq('id', paymentId).maybeSingle()
  if (!o?.stripe_session) return 'unknown'
  if (o.paid_at) return 'already'
  const s = await stripe<Session>('GET', `checkout/sessions/${encodeURIComponent(o.stripe_session)}`, { expand: ['payment_intent.latest_charge'] })
  if (!s.ok) return 'unknown'
  if (s.data.payment_status !== 'paid') {
    if (s.data.status !== 'expired') return 'waiting'
    if (o.status === 'waiting') await admin.rpc('online_payment_release', { p_id: o.id })
    return 'expired'
  }
  const pi = s.data.payment_intent, card = pi?.latest_charge?.payment_method_details?.card
  if (!pi) return 'unknown'
  const { data, error } = await admin.rpc('online_payment_paid', { p: {
    id: o.id, session: s.data.id, intent: pi.id, charge: pi.latest_charge?.id ?? null, amount: fromMinor(s.data.amount_total, s.data.currency), currency: s.data.currency, livemode: s.data.livemode,
    fingerprint: card?.fingerprint ?? null, brand: card?.brand ?? null, last4: card?.last4 ?? null, risk_level: pi.latest_charge?.outcome?.risk_level ?? null,
  } })
  if (error) { console.error('[payments] not recorded', error.message); throw new Error('Payment not recorded') }
  const r = data as { state: 'paid' | 'late' | 'already'; appointment_id: string | null }
  try {
    if (r.state === 'paid' && r.appointment_id) await sendPaidBookingEmails(admin, r.appointment_id)
    if (r.state === 'late') {
      await runRefunds(admin, o.owner_id)
      if (o.client_email) {
        const { data: biz } = await admin.from('profiles').select('salon_name, salon_logo_url, email, locale').eq('id', o.owner_id).single()
        const L = emailText(o.appointment_id ? (await bookingLangs(admin, [o.appointment_id])).get(o.appointment_id) : null, biz?.locale), { t } = L
        const salon = biz?.salon_name ?? 'Your salon'
        await sendEmail({ to: o.client_email, fromName: biz?.salon_name ?? undefined, replyTo: biz?.email ?? undefined, subject: `${t('Your payment is being returned')} — ${salon}`,
          html: emailLayout(t('Your payment is being returned'), `<p>${escapeHtml(t('Hi {name},', { name: String(o.client_name ?? '').split(' ')[0] }))}</p>
            <p>${boldLine(L, 'Your payment of {amount} arrived after your time had been given back, so there is no booking. The full amount goes back to your card, usually within 5 to 10 days.', { amount: formatPrice(Number(o.amount), o.currency, L.locale(biz?.locale ?? 'en-US')) })}</p>
            <p>${escapeHtml(t('Please book another time if you’d still like to come.'))}</p>`, { name: salon, logo: biz?.salon_logo_url ?? null, text: brandText(L) }) })
      }
    }
  } catch (e) { console.error('[payments] emails', e instanceof Error ? e.message : e) }
  return r.state
}

/** Sends the refunds that are waiting to Stripe. The refund's id is Stripe's idempotency key, so a repeat can't pay twice. */
export async function runRefunds(admin: SupabaseClient, ownerId?: string): Promise<{ sent: number; failed: number; retry: number }> {
  const out = { sent: 0, failed: 0, retry: 0 }
  if (!paymentsConfigured()) return out
  const { data, error } = await admin.rpc('claim_online_refunds', { p_limit: 20, p_owner: ownerId ?? null })
  if (error) { console.error('[payments] refunds', error.message); return out }
  for (const r of (data ?? []) as { id: string; payment_id: string; amount: number; currency: string; stripe_intent: string | null; livemode: boolean }[]) {
    const wrongMode = r.livemode !== stripeLive()
    const s = wrongMode || !r.stripe_intent ? null
      : await stripe<{ id: string; status: string; failure_reason?: string }>('POST', 'refunds', { payment_intent: r.stripe_intent, amount: toMinor(Number(r.amount), r.currency), reason: 'requested_by_customer', metadata: { refund_id: r.id, payment_id: r.payment_id } }, `refund-${r.id}`)
    const res: { p_outcome: 'done' | 'retry' | 'refused'; p_stripe?: string; p_error?: string } =
      !s ? { p_outcome: 'refused', p_error: wrongMode ? 'Paid with a different Stripe key (test or live)' : 'No Stripe payment' }
      : s.ok ? (s.data.status === 'failed' || s.data.status === 'canceled' ? { p_outcome: 'refused', p_error: s.data.failure_reason ?? s.data.status } : { p_outcome: 'done', p_stripe: s.data.id })
      : s.code === 'charge_already_refunded' ? { p_outcome: 'done' }
      : s.unsure ? { p_outcome: 'retry', p_error: s.message } : { p_outcome: 'refused', p_error: s.message }
    await admin.rpc('online_refund_result', { p_id: r.id, ...res })
    if (res.p_outcome === 'done') out.sent++; else if (res.p_outcome === 'retry') out.retry++; else out.failed++
  }
  return out
}

/** Every 15 minutes: gives unpaid times back and sends waiting refunds. */
export async function runPayments(admin: SupabaseClient): Promise<{ released: number; refunds?: Awaited<ReturnType<typeof runRefunds>> }> {
  const out: Awaited<ReturnType<typeof runPayments>> = { released: 0 }
  if (!paymentsConfigured()) return out
  const { data, error } = await admin.rpc('online_payments_due', { p_limit: 30 })
  if (error) { if (!/could not find|does not exist/i.test(error.message)) console.error('[payments] due', error.message); return out }
  for (const d of (data ?? []) as { id: string; stripe_session: string | null; overdue: boolean }[]) {
    try {
      let state = d.stripe_session ? await settle(admin, d.id) : 'expired'
      // still open: close it first, then look again, so a payment in the last second isn't missed
      if (state === 'waiting') { await closeSessions([d.stripe_session]); state = await settle(admin, d.id) }
      if (state === 'expired' || (d.overdue && (state === 'unknown' || state === 'waiting'))) { await admin.rpc('online_payment_release', { p_id: d.id }); out.released++ }
    } catch (e) { console.error('[payments] due', d.id, e instanceof Error ? e.message : e) }
  }
  out.refunds = await runRefunds(admin)
  return out
}

// ─── What Stripe tells us ───────────────────────────────────────────────────
type Obj = Record<string, unknown> & { id: string; metadata?: Record<string, string>; client_reference_id?: string; payment_intent?: string | { id: string } | null; amount?: number; amount_refunded?: number; currency?: string; status?: string; charge?: string }
export type StripeEvent = { id: string; type: string; livemode: boolean; data: { object: Obj } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const intentOf = (o: Obj) => (typeof o.payment_intent === 'string' ? o.payment_intent : o.payment_intent?.id ?? null)

async function warnAdmins(title: string, rows: [string, string | null][]) {
  const to = adminEmails()
  if (to.length) await sendEmail({ to, subject: title, html: emailLayout(title, `${detailsTable(rows)}<p><a href="${siteUrl()}/admin?tab=payments">Open payments →</a></p>`) })
}

/** Throws when it couldn't be handled, so Stripe sends the event again. */
export async function handleEvent(admin: SupabaseClient, e: StripeEvent): Promise<void> {
  const o = e.data.object
  const must = async (fn: string, args: Record<string, unknown>) => { const { data, error } = await admin.rpc(fn, args); if (error) throw new Error(`${fn}: ${error.message}`); return data }

  if (e.type.startsWith('checkout.session.')) {
    if (!o.client_reference_id || !UUID.test(o.client_reference_id)) return // not one of ours
    if ((await settle(admin, o.client_reference_id)) === 'unknown') {
      const { data } = await admin.from('online_payments').select('stripe_session').eq('id', o.client_reference_id).maybeSingle()
      if (data?.stripe_session) throw new Error('Stripe could not be asked')
    }
    return
  }
  if (e.type === 'payment_intent.payment_failed') {
    const id = o.metadata?.payment_id
    if (!id || !UUID.test(id)) return
    if (await must('online_payment_declined', { p_id: id })) {
      const { data } = await admin.from('online_payments').select('stripe_session').eq('id', id).maybeSingle()
      await closeSessions([data?.stripe_session])
    }
    return
  }
  const intent = intentOf(o), currency = o.currency ?? 'usd'
  if (e.type === 'charge.refunded') { if (intent) await must('online_refund_external', { p_intent: intent, p_total: fromMinor(o.amount_refunded ?? 0, currency) }); return }
  if (e.type === 'refund.failed') { const id = o.metadata?.refund_id; if (id && UUID.test(id)) await must('online_refund_result', { p_id: id, p_outcome: 'refused', p_error: 'The bank refused the refund' }); return }

  const dispute = { 'charge.dispute.created': 'opened', 'charge.dispute.funds_withdrawn': 'withdrawn', 'charge.dispute.funds_reinstated': 'returned' }[e.type]
    ?? (e.type === 'charge.dispute.closed' ? (o.status === 'lost' ? 'lost' : 'won') : null)
  if (dispute && intent) {
    const r = await must('online_dispute', { p: { intent, dispute: o.id, kind: dispute, amount: fromMinor(o.amount ?? 0, currency) } }) as { owner_id: string; client: string; amount: number; currency: string; new: boolean; paused: boolean } | null
    if (r?.new) {
      const { data: biz } = await admin.from('profiles').select('salon_name').eq('id', r.owner_id).single()
      await warnAdmins(r.paused ? 'Online payments stopped for a salon' : 'A payment was disputed', [['Salon', biz?.salon_name ?? null], ['Client', r.client], ['Amount', `${r.amount} ${r.currency}`], ['Payments stopped', r.paused ? 'Yes: second dispute in 90 days' : 'No']])
    }
    return
  }
  if (e.type === 'radar.early_fraud_warning.created' && intent) {
    const r = await must('online_payment_flag', { p_intent: intent, p_reason: 'The card’s bank reported fraud' }) as { owner_id: string; client: string; amount: number; currency: string } | null
    if (r) await warnAdmins('A bank reported a payment as fraud', [['Client', r.client], ['Amount', `${r.amount} ${r.currency}`], ['What to do', 'Refund it now to avoid a dispute, unless the client has already been in']])
  }
}

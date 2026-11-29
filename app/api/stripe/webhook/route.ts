import { NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe, recordInvoice, recordRefund, siteUrl, syncSubscription } from '@/lib/billing/stripe'
import { formatCents } from '@/lib/billing/plans'
import { sendEmail, emailLayout, escapeHtml } from '@/lib/email'

export const runtime = 'nodejs'

/**
 * Stripe webhook. In Stripe → Developers → Webhooks, send these events to /api/stripe/webhook:
 *   checkout.session.completed
 *   customer.subscription.created, customer.subscription.updated, customer.subscription.deleted,
 *   customer.subscription.trial_will_end, customer.subscription.paused, customer.subscription.resumed
 *   invoice.paid, invoice.payment_failed, invoice.payment_action_required, invoice.finalized
 *   charge.refunded
 *
 * Safety:
 *  - signature verified; every event id stored once in billing_events (duplicates are skipped)
 *  - subscription events re-read the subscription from Stripe instead of trusting the event body,
 *    so out-of-order delivery can never roll an account back to an older state
 *  - a failure returns 500 so Stripe retries; the daily reconcile job (/api/cron/billing-sync)
 *    repairs anything still missed
 */
export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secret) return NextResponse.json({ error: 'Webhook not configured' }, { status: 503 })

  const payload = await request.text()
  const signature = request.headers.get('stripe-signature') ?? ''

  let event: Stripe.Event
  try {
    event = getStripe().webhooks.constructEvent(payload, signature, secret)
  } catch (err) {
    console.error('[stripe webhook] bad signature', err)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  const admin = createAdminClient()

  const { data: seen } = await admin.from('billing_events').select('processed_at').eq('id', event.id).maybeSingle()
  if (seen?.processed_at) return NextResponse.json({ received: true, duplicate: true })
  await admin.from('billing_events').upsert({ id: event.id, type: event.type, payload: event as unknown as object })

  try {
    let ownerId: string | null = null
    const stripe = getStripe()
    const fresh = async (id: string) => stripe.subscriptions.retrieve(id, { expand: ['latest_invoice'] })

    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object as Stripe.Checkout.Session
        if (s.mode === 'subscription' && s.subscription) {
          ownerId = (await syncSubscription(await fresh(typeof s.subscription === 'string' ? s.subscription : s.subscription.id), admin)).ownerId
        }
        break
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
      case 'customer.subscription.paused':
      case 'customer.subscription.resumed': {
        const sub = event.data.object as Stripe.Subscription
        ownerId = (await syncSubscription(await fresh(sub.id), admin)).ownerId
        break
      }
      case 'customer.subscription.trial_will_end': {
        const sub = await fresh((event.data.object as Stripe.Subscription).id)
        const r = await syncSubscription(sub, admin)
        ownerId = r.ownerId
        if (sub.status === 'trialing' && !sub.cancel_at_period_end && !sub.cancel_at && sub.trial_end) {
          await trialEndingEmail(admin, ownerId, sub)
        }
        break
      }
      case 'invoice.paid':
      case 'invoice.finalized':
      case 'invoice.payment_failed':
      case 'invoice.payment_action_required': {
        const inv = event.data.object as Stripe.Invoice
        ownerId = await recordInvoice(inv, admin)
        const subId = inv.parent?.subscription_details?.subscription
        if (subId) await syncSubscription(await fresh(typeof subId === 'string' ? subId : subId.id), admin)
        if ((event.type === 'invoice.payment_failed' || event.type === 'invoice.payment_action_required') && ownerId && inv.customer_email && inv.amount_due > 0) {
          const needsAction = event.type === 'invoice.payment_action_required'
          await sendEmail({
            to: inv.customer_email,
            subject: needsAction ? 'Please confirm your SnipForce payment' : 'Action needed: your SnipForce payment failed',
            html: emailLayout(
              needsAction ? 'Your bank needs you to confirm this payment' : 'We couldn’t process your payment',
              `<p>${needsAction
                ? `Your bank asked for an extra check on your SnipForce payment of ${escapeHtml(formatCents(inv.amount_due, inv.currency))}. It only takes a moment.`
                : `Your SnipForce payment of ${escapeHtml(formatCents(inv.amount_due, inv.currency))} didn’t go through. Your account stays open while we retry over the next few days — please update your card to avoid interruption.`}</p>
               ${inv.hosted_invoice_url ? `<p><a href="${escapeHtml(inv.hosted_invoice_url)}" style="color:#3c3591;font-weight:600">${needsAction ? 'Confirm payment' : 'Pay now'} →</a></p>` : ''}
               <p><a href="${siteUrl()}/billing" style="color:#3c3591">Update payment method in SnipForce →</a></p>`,
            ),
          })
        }
        break
      }
      case 'charge.refunded': {
        ownerId = await recordRefund(event.data.object as Stripe.Charge, admin)
        break
      }
      default:
        break
    }

    await admin.from('billing_events').update({ processed_at: new Date().toISOString(), owner_id: ownerId, error: null }).eq('id', event.id)
    return NextResponse.json({ received: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[stripe webhook] processing failed', event.type, message)
    await admin.from('billing_events').update({ error: message }).eq('id', event.id)
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 })
  }
}

/** Sent 3 days before a card-backed trial ends: exact amount and date, and how to cancel. */
async function trialEndingEmail(admin: ReturnType<typeof createAdminClient>, ownerId: string, sub: Stripe.Subscription) {
  const { data: profile } = await admin.from('profiles').select('email, salon_name').eq('id', ownerId).maybeSingle()
  if (!profile?.email || !sub.trial_end) return
  let amount = ''
  try {
    const upcoming = await getStripe().invoices.createPreview({ customer: typeof sub.customer === 'string' ? sub.customer : sub.customer.id, subscription: sub.id })
    amount = formatCents(upcoming.amount_due, upcoming.currency)
  } catch { /* amount is optional in the email */ }
  const date = new Date(sub.trial_end * 1000).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  await sendEmail({
    to: profile.email,
    subject: `Your SnipForce trial ends on ${date}`,
    html: emailLayout(
      'Your free trial is ending soon',
      `<p>Hi${profile.salon_name ? ` ${escapeHtml(profile.salon_name)}` : ''}, your SnipForce free trial ends on <strong>${escapeHtml(date)}</strong>.</p>
       <p>${amount ? `We’ll then charge <strong>${escapeHtml(amount)}</strong> to the card on file` : 'Your subscription will then start on the card on file'} and your account continues without interruption.</p>
       <p>Not for you? Cancel before ${escapeHtml(date)} under <a href="${siteUrl()}/billing" style="color:#3c3591">Plan &amp; billing</a> and you won’t be charged.</p>`,
    ),
  })
}

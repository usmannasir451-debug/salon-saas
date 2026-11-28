import { NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe, recordInvoice, syncSubscription } from '@/lib/billing/stripe'
import { sendEmail, emailLayout, escapeHtml } from '@/lib/email'
import { siteUrl } from '@/lib/billing/stripe'

export const runtime = 'nodejs'

/**
 * Stripe webhook. Configure in Stripe → Developers → Webhooks with these events:
 *   checkout.session.completed, customer.subscription.created,
 *   customer.subscription.updated, customer.subscription.deleted,
 *   customer.subscription.trial_will_end, invoice.paid, invoice.payment_failed
 * Every event is stored in billing_events by id, so retries are processed once.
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

  // Idempotency: skip events we've already processed successfully
  const { data: seen } = await admin.from('billing_events').select('processed_at').eq('id', event.id).maybeSingle()
  if (seen?.processed_at) return NextResponse.json({ received: true, duplicate: true })
  await admin.from('billing_events').upsert({ id: event.id, type: event.type, payload: event as unknown as object })

  try {
    let ownerId: string | null = null
    const stripe = getStripe()

    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object as Stripe.Checkout.Session
        if (s.mode === 'subscription' && s.subscription) {
          const sub = await stripe.subscriptions.retrieve(typeof s.subscription === 'string' ? s.subscription : s.subscription.id)
          ownerId = (await syncSubscription(sub, admin)).ownerId
        }
        break
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const sub = event.data.object as Stripe.Subscription
        ownerId = (await syncSubscription(sub, admin)).ownerId
        break
      }
      case 'customer.subscription.trial_will_end': {
        const sub = event.data.object as Stripe.Subscription
        ownerId = (sub.metadata?.owner_id as string) ?? null
        break
      }
      case 'invoice.paid':
      case 'invoice.payment_failed': {
        const inv = event.data.object as Stripe.Invoice
        ownerId = await recordInvoice(inv, admin)
        if (event.type === 'invoice.payment_failed' && ownerId && inv.customer_email) {
          await sendEmail({
            to: inv.customer_email,
            subject: 'Action needed: your SnipForce payment failed',
            html: emailLayout(
              'We couldn’t process your payment',
              `<p>Your latest SnipForce payment didn’t go through. Your account stays open while we retry, but please update your card to avoid interruption.</p>
               <p><a href="${siteUrl()}/billing" style="color:#3c3591">Update payment method →</a></p>
               ${inv.hosted_invoice_url ? `<p style="font-size:13px;color:#64748b">Invoice: <a href="${escapeHtml(inv.hosted_invoice_url)}">${escapeHtml(inv.number ?? 'view')}</a></p>` : ''}`,
            ),
          })
        }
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
    // 500 → Stripe retries with backoff
    return NextResponse.json({ error: 'Processing failed' }, { status: 500 })
  }
}

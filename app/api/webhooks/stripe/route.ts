import { createAdminClient } from '@/lib/supabase/admin'
import { paymentsConfigured, stripeLive } from '@/lib/stripe/api'
import { stripeSignatureOk } from '@/lib/stripe/core'
import { handleEvent, type StripeEvent } from '@/lib/stripe/payments'

export const runtime = 'nodejs'
export const maxDuration = 60

/** Stripe calls this when a payment, refund or dispute changes. Only messages signed by Stripe are read (SETUP.md §43). */
export async function POST(request: Request) {
  if (!paymentsConfigured()) return new Response('Not set up', { status: 503 })
  const body = await request.text()
  if (body.length > 1_000_000 || !stripeSignatureOk(process.env.STRIPE_WEBHOOK_SECRET!, body, request.headers.get('stripe-signature'))) return new Response('Bad signature', { status: 400 })

  let event: StripeEvent
  try { event = JSON.parse(body) as StripeEvent } catch { return new Response('Bad message', { status: 400 }) }
  if (!event?.id || !event.type || !event.data?.object) return new Response('Bad message', { status: 400 })
  // a test event must never touch real money, or the other way round
  if (event.livemode !== stripeLive()) return new Response('Other mode', { status: 200 })

  const admin = createAdminClient()
  const { data: seen } = await admin.from('stripe_events').select('id').eq('id', event.id).maybeSingle()
  if (seen) return new Response('ok')
  try {
    await handleEvent(admin, event)
  } catch (e) {
    console.error('[stripe webhook]', event.type, e instanceof Error ? e.message : e)
    return new Response('Try again', { status: 500 })
  }
  // noted only once it worked; every step is safe to repeat
  await admin.from('stripe_events').upsert({ id: event.id, type: event.type }, { onConflict: 'id', ignoreDuplicates: true })
  return new Response('ok')
}

import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensureCustomer, ensureStripePrice, getStripe, siteUrl, stripeConfigured } from '@/lib/billing/stripe'
import type { Plan } from '@/lib/billing/plans'

/**
 * POST { planId, months, extraBranches? }
 * Creates a Stripe Checkout session for the signed-in salon OWNER.
 * If the account is still inside its free trial, Stripe starts billing only
 * when the trial ends, so subscribing early never costs the customer days.
 */
export async function POST(request: Request) {
  if (!stripeConfigured()) {
    return NextResponse.json({ error: 'Payments are not configured yet. Please contact support.' }, { status: 503 })
  }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })

  const { data: access } = await supabase.rpc('get_account_access').maybeSingle<{ is_owner: boolean }>()
  if (!access?.is_owner) {
    return NextResponse.json({ error: 'Only the account owner can manage billing.' }, { status: 403 })
  }

  const body = (await request.json().catch(() => ({}))) as { planId?: string; months?: number; extraBranches?: number }
  const months = Number(body.months)
  if (![1, 6, 12].includes(months)) return NextResponse.json({ error: 'Invalid billing period' }, { status: 400 })
  const extraBranches = Math.max(0, Math.min(50, Math.floor(Number(body.extraBranches) || 0)))

  const admin = createAdminClient()
  const { data: plan } = await admin
    .from('plans')
    .select('*, plan_prices(*)')
    .eq('id', body.planId ?? '')
    .eq('is_active', true)
    .maybeSingle<Plan>()
  if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 })

  const { data: profile } = await admin
    .from('profiles')
    .select('email, salon_name, salon_currency, trial_ends_at, subscription_status')
    .eq('id', user.id)
    .single()

  const { data: existingSub } = await admin
    .from('subscriptions')
    .select('stripe_subscription_id, status')
    .eq('owner_id', user.id)
    .maybeSingle()
  if (existingSub?.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(existingSub.status)) {
    return NextResponse.json({ error: 'You already have a subscription. Use "Manage billing" to change plans.', portal: true }, { status: 409 })
  }

  // Bill in USD unless the plan has a price in the salon's own currency
  const salonCurrency = (profile?.salon_currency ?? 'usd').toLowerCase()
  const pick = (kind: 'base' | 'extra_branch', cur: string) =>
    plan.plan_prices.find((p) => p.is_active && p.kind === kind && p.interval_months === months && p.currency === cur)
  const currency = pick('base', salonCurrency) ? salonCurrency : 'usd'
  const base = pick('base', currency)
  if (!base) return NextResponse.json({ error: 'This billing period is not available for this plan.' }, { status: 400 })

  const lineItems: { price: string; quantity: number }[] = [{ price: await ensureStripePrice(plan, base), quantity: 1 }]
  if (extraBranches > 0) {
    const extra = pick('extra_branch', currency)
    if (!plan.extra_branch_allowed || !extra) {
      return NextResponse.json({ error: 'This plan does not support additional locations.' }, { status: 400 })
    }
    lineItems.push({ price: await ensureStripePrice(plan, extra), quantity: extraBranches })
  }

  const customerId = await ensureCustomer(user.id, profile?.email ?? user.email!, profile?.salon_name)

  // Carry the remaining in-app trial over to Stripe (Stripe requires ≥ 48h in the future)
  let trialEnd: number | undefined
  if (profile?.subscription_status === 'trialing' && profile.trial_ends_at) {
    const t = Math.floor(new Date(profile.trial_ends_at).getTime() / 1000)
    if (t - Date.now() / 1000 > 48 * 3600) trialEnd = t
  }

  const session = await getStripe().checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    client_reference_id: user.id,
    line_items: lineItems,
    allow_promotion_codes: true,
    billing_address_collection: 'auto',
    customer_update: { address: 'auto', name: 'auto' },
    subscription_data: {
      metadata: { owner_id: user.id, plan_id: plan.id },
      ...(trialEnd ? { trial_end: trialEnd } : {}),
    },
    metadata: { owner_id: user.id, plan_id: plan.id },
    success_url: `${siteUrl()}/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl()}/billing?checkout=cancelled`,
  })

  return NextResponse.json({ url: session.url })
}

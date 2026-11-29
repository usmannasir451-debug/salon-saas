import { NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensureCustomer, ensureStripePrice, getStripe, siteUrl, stripeConfigured, LIVE_STATUSES } from '@/lib/billing/stripe'
import { formatCents, priceFor, quote, type Plan } from '@/lib/billing/plans'

/**
 * POST { planId, months, locations, staff }
 * Starts a subscription in Stripe Checkout for the signed-in salon OWNER.
 *  - New businesses get the plan's free trial (7 days by default). The card is
 *    collected and verified now; nothing is charged until the trial ends.
 *  - Businesses still on an old no-card trial keep their remaining days.
 *  - A business that already used its trial pays from day one.
 * Add-on quantities are worked out on the server from locations/staff with the
 * same quote() the pricing page uses, so the customer pays exactly what they saw.
 */
export async function POST(request: Request) {
  if (!stripeConfigured()) {
    return NextResponse.json({ error: 'Payments are not configured yet. Please contact support.' }, { status: 503 })
  }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })

  const { data: access } = await supabase.rpc('get_account_access').maybeSingle<{ is_owner: boolean }>()
  if (!access?.is_owner) return NextResponse.json({ error: 'Only the account owner can manage billing.' }, { status: 403 })

  const body = (await request.json().catch(() => ({}))) as { planId?: string; months?: number; locations?: number; staff?: number }
  const months = Number(body.months)
  if (![1, 6, 12].includes(months)) return NextResponse.json({ error: 'Invalid billing period' }, { status: 400 })

  const admin = createAdminClient()
  const { data: plan } = await admin.from('plans').select('*, plan_prices(*)').eq('id', body.planId ?? '').eq('is_active', true).maybeSingle<Plan>()
  if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 })
  if (plan.contact_sales) return NextResponse.json({ error: 'This plan is set up with our team — please talk to sales.' }, { status: 400 })

  const [{ data: profile }, { data: row }, branchCount, staffCount] = await Promise.all([
    admin.from('profiles').select('email, salon_name, salon_currency, trial_ends_at, subscription_status').eq('id', user.id).single(),
    admin.from('subscriptions').select('stripe_subscription_id, stripe_customer_id, status, trial_used').eq('owner_id', user.id).maybeSingle(),
    admin.from('branches').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
    admin.from('staff').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_active', true),
  ])

  if (row?.stripe_subscription_id && (LIVE_STATUSES as readonly string[]).includes(row.status)) {
    return NextResponse.json({ error: 'You already have a subscription — change it from Plan & billing.', hasSubscription: true }, { status: 409 })
  }

  // Never sell less than the business already uses
  const locations = Math.max(1, Math.floor(Number(body.locations) || 1), branchCount.count ?? 0)
  const staff = Math.max(1, Math.floor(Number(body.staff) || 1), staffCount.count ?? 0)

  // Bill in the salon's own currency when the plan has prices in it, otherwise USD
  const salonCurrency = (profile?.salon_currency ?? 'usd').toLowerCase()
  const currency = priceFor(plan, months, salonCurrency) ? salonCurrency : 'usd'
  const q = quote(plan, months, locations, staff, currency)
  if (!q.fits) {
    const msg = q.reason === 'locations' ? `${plan.name} doesn’t include ${locations} locations.`
      : q.reason === 'staff' ? `${plan.name} doesn’t include ${staff} staff.`
      : q.reason === 'too_large' ? 'For a business this size, please talk to sales.'
      : 'This billing period isn’t available for this plan.'
    return NextResponse.json({ error: msg }, { status: 400 })
  }

  const lineItems: { price: string; quantity: number }[] = [{ price: await ensureStripePrice(plan, priceFor(plan, months, currency)!), quantity: 1 }]
  if (q.extraBranches > 0) lineItems.push({ price: await ensureStripePrice(plan, priceFor(plan, months, currency, 'extra_branch')!), quantity: q.extraBranches })
  if (q.extraStaff > 0) lineItems.push({ price: await ensureStripePrice(plan, priceFor(plan, months, currency, 'extra_staff')!), quantity: q.extraStaff })

  const customerId = await ensureCustomer(user.id, profile?.email ?? user.email!, profile?.salon_name)
  const stripe = getStripe()

  // One checkout at a time: close any other open checkout for this customer, so two tabs can't
  // create two subscriptions (the webhook also cancels and refunds a duplicate if one slips through).
  const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 10 })
  await Promise.all(open.data.map((s) => stripe.checkout.sessions.expire(s.id).catch(() => null)))

  // Trial: fresh trial for a new business, remaining days for an old no-card trial, none otherwise
  const subscriptionData: Stripe.Checkout.SessionCreateParams.SubscriptionData = {
    metadata: { owner_id: user.id, plan_id: plan.id },
    trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
  }
  let trialEndsAt: Date | null = null
  const legacyTrialEnd = profile?.subscription_status === 'trialing' && profile.trial_ends_at ? new Date(profile.trial_ends_at) : null
  if (legacyTrialEnd && legacyTrialEnd.getTime() - Date.now() > 48 * 3600_000) {
    subscriptionData.trial_end = Math.floor(legacyTrialEnd.getTime() / 1000)
    trialEndsAt = legacyTrialEnd
  } else if (!row?.trial_used && profile?.subscription_status === 'incomplete' && plan.trial_days > 0) {
    subscriptionData.trial_period_days = plan.trial_days
    trialEndsAt = new Date(Date.now() + plan.trial_days * 86_400_000)
  }

  const priceText = `${formatCents(q.totalCents, currency)}${months === 1 ? '/month' : ` every ${months} months`}`
  const submitMessage = trialEndsAt
    ? `You won’t be charged today. Your free trial ends ${trialEndsAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}, then ${priceText} until you cancel. Cancel any time before then from Plan & billing and you won’t be charged.`
    : `You’ll be charged ${priceText} until you cancel. Cancel any time from Plan & billing.`

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    client_reference_id: user.id,
    line_items: lineItems,
    payment_method_collection: 'always',          // card required, even for a free trial
    allow_promotion_codes: true,
    billing_address_collection: 'auto',
    customer_update: { address: 'auto', name: 'auto' },
    tax_id_collection: { enabled: true },
    ...(process.env.STRIPE_AUTOMATIC_TAX === 'true' ? { automatic_tax: { enabled: true } } : {}),
    subscription_data: subscriptionData,
    custom_text: { submit: { message: submitMessage } },
    metadata: { owner_id: user.id, plan_id: plan.id },
    success_url: `${siteUrl()}/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl()}/billing?checkout=cancelled`,
  })

  return NextResponse.json({ url: session.url })
}

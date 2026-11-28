import 'server-only'
import Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Plan, PlanPrice } from './plans'

let _stripe: Stripe | null = null

export function stripeConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY
}

export function getStripe(): Stripe {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set')
  if (!_stripe) _stripe = new Stripe(process.env.STRIPE_SECRET_KEY)
  return _stripe
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/$/, '')
}

/** Statuses that grant access to the product. */
export const ACCESS_STATUSES = ['active', 'trialing', 'past_due'] as const

/**
 * Prices live in our database (editable in /admin). The matching Stripe Price is
 * created lazily on first use and its id stored back, so you never have to copy
 * price ids by hand. Stripe prices are immutable: changing an amount in /admin
 * clears stripe_price_id and a new Stripe price is created on the next checkout,
 * while existing subscribers keep their current price.
 */
export async function ensureStripePrice(plan: Pick<Plan, 'id' | 'name'>, price: PlanPrice): Promise<string> {
  if (price.stripe_price_id) return price.stripe_price_id
  const stripe = getStripe()
  const admin = createAdminClient()

  const productId = `snipforce_${plan.id}${price.kind === 'extra_branch' ? '_extra_location' : ''}`
  try {
    await stripe.products.retrieve(productId)
  } catch {
    await stripe.products.create({
      id: productId,
      name: price.kind === 'extra_branch' ? `SnipForce ${plan.name} — additional location` : `SnipForce ${plan.name}`,
      metadata: { plan_id: plan.id, kind: price.kind },
    })
  }

  const created = await stripe.prices.create({
    product: productId,
    currency: price.currency,
    unit_amount: price.amount_cents,
    recurring: { interval: 'month', interval_count: price.interval_months },
    metadata: { plan_id: plan.id, kind: price.kind, plan_price_id: price.id },
  })

  await admin.from('plan_prices').update({ stripe_price_id: created.id }).eq('id', price.id)
  return created.id
}

/** Find or create the Stripe customer for a salon owner. */
export async function ensureCustomer(ownerId: string, email: string, name?: string | null): Promise<string> {
  const admin = createAdminClient()
  const { data: existing } = await admin
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('owner_id', ownerId)
    .maybeSingle()
  if (existing?.stripe_customer_id) return existing.stripe_customer_id

  const customer = await getStripe().customers.create({
    email,
    name: name ?? undefined,
    metadata: { owner_id: ownerId },
  })
  await admin
    .from('subscriptions')
    .upsert({ owner_id: ownerId, stripe_customer_id: customer.id, status: 'incomplete' }, { onConflict: 'owner_id' })
  return customer.id
}

function mapStatus(s: Stripe.Subscription.Status): string {
  switch (s) {
    case 'active': return 'active'
    case 'trialing': return 'trialing'
    case 'past_due': return 'past_due'
    case 'canceled':
    case 'incomplete_expired': return 'canceled'
    case 'unpaid': return 'suspended'
    case 'paused': return 'suspended'
    default: return 'incomplete'
  }
}

/**
 * Single source of truth for turning a Stripe subscription into account state.
 * Called from the webhook (and after checkout) — idempotent.
 */
export async function syncSubscription(sub: Stripe.Subscription, admin: SupabaseClient = createAdminClient()) {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id

  let ownerId = (sub.metadata?.owner_id as string | undefined) || null
  if (!ownerId) {
    const { data } = await admin.from('subscriptions').select('owner_id').eq('stripe_customer_id', customerId).maybeSingle()
    ownerId = data?.owner_id ?? null
  }
  if (!ownerId) throw new Error(`No owner for Stripe customer ${customerId}`)

  // Identify base plan + extra locations from the subscription items
  let planId: string | null = null
  let intervalMonths: number | null = null
  let extraBranches = 0
  let mrrCents = 0
  let periodEnd: number | null = null
  let currency: string | null = null

  for (const item of sub.items.data) {
    const md = item.price.metadata ?? {}
    const qty = item.quantity ?? 1
    const months = item.price.recurring?.interval === 'year'
      ? 12 * (item.price.recurring.interval_count ?? 1)
      : (item.price.recurring?.interval_count ?? 1)
    mrrCents += Math.round(((item.price.unit_amount ?? 0) * qty) / months)
    currency = item.price.currency
    periodEnd = Math.max(periodEnd ?? 0, item.current_period_end ?? 0)
    if (md.kind === 'extra_branch') extraBranches += qty
    else {
      planId = md.plan_id ?? planId
      intervalMonths = months
    }
  }

  const status = mapStatus(sub.status)

  await admin.from('subscriptions').upsert(
    {
      owner_id: ownerId,
      stripe_customer_id: customerId,
      stripe_subscription_id: sub.id,
      plan_id: planId,
      interval_months: intervalMonths,
      currency,
      status,
      extra_branches: extraBranches,
      mrr_cents: ['active', 'past_due'].includes(status) ? mrrCents : 0,
      current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
      cancel_at_period_end: sub.cancel_at_period_end,
      canceled_at: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'owner_id' },
  )

  // Apply entitlements from the plan
  const update: Record<string, unknown> = {
    subscription_status: status,
    billing_mode: 'stripe',
  }
  if (planId) {
    const { data: plan } = await admin
      .from('plans')
      .select('id, max_branches, max_staff, modules')
      .eq('id', planId)
      .maybeSingle()
    if (plan) {
      update.plan_id = plan.id
      update.max_branches = plan.max_branches == null ? null : plan.max_branches + extraBranches
      update.max_staff = plan.max_staff
      update.enabled_modules = plan.modules
    }
  }
  if (status === 'active') update.trial_ends_at = null
  if (status === 'trialing' && sub.trial_end) update.trial_ends_at = new Date(sub.trial_end * 1000).toISOString()
  await admin.from('profiles').update(update).eq('id', ownerId)

  return { ownerId, status, planId }
}

export async function recordInvoice(inv: Stripe.Invoice, admin: SupabaseClient = createAdminClient()) {
  const customerId = typeof inv.customer === 'string' ? inv.customer : inv.customer?.id
  let ownerId: string | null = (inv.parent?.subscription_details?.metadata?.owner_id as string | undefined) ?? null
  if (!ownerId && customerId) {
    const { data } = await admin.from('subscriptions').select('owner_id').eq('stripe_customer_id', customerId).maybeSingle()
    ownerId = data?.owner_id ?? null
  }
  await admin.from('billing_invoices').upsert({
    id: inv.id,
    owner_id: ownerId,
    stripe_customer_id: customerId ?? null,
    number: inv.number,
    status: inv.status,
    currency: inv.currency,
    amount_due_cents: inv.amount_due,
    amount_paid_cents: inv.amount_paid,
    hosted_invoice_url: inv.hosted_invoice_url ?? null,
    invoice_pdf: inv.invoice_pdf ?? null,
    period_start: inv.period_start ? new Date(inv.period_start * 1000).toISOString() : null,
    period_end: inv.period_end ? new Date(inv.period_end * 1000).toISOString() : null,
    created_at: new Date(inv.created * 1000).toISOString(),
  })
  return ownerId
}

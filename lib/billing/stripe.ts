import 'server-only'
import Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Plan, PlanPrice, PriceKind } from './plans'

let _stripe: Stripe | null = null

export function stripeConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY
}

export function getStripe(): Stripe {
  if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is not set')
  if (!_stripe) {
    // STRIPE_API_HOST is only for the local test harness (a fake Stripe); never set it in production.
    const host = process.env.STRIPE_API_HOST
    _stripe = host
      ? new Stripe(process.env.STRIPE_SECRET_KEY, { host: host.split(':')[0], port: Number(host.split(':')[1] ?? 80), protocol: 'http', maxNetworkRetries: 0 })
      : new Stripe(process.env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2 })
  }
  return _stripe
}

export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/$/, '')
}

/** Our statuses that still grant access to the product. */
export const LIVE_STATUSES = ['active', 'trialing', 'past_due'] as const
const isLive = (s: string | null | undefined) => !!s && (LIVE_STATUSES as readonly string[]).includes(s)

const PRODUCT_SUFFIX: Record<PriceKind, string> = { base: '', extra_branch: '_extra_location', extra_staff: '_extra_staff' }
const PRODUCT_NAME: Record<PriceKind, (plan: string) => string> = {
  base: (p) => `SnipForce ${p}`,
  extra_branch: (p) => `SnipForce ${p} — additional location`,
  extra_staff: (p) => `SnipForce ${p} — additional staff member`,
}

/**
 * Prices live in our database (editable in /admin). The matching Stripe Price is
 * created on first use and its id stored back, so price ids are never copied by
 * hand. Stripe prices are immutable: changing an amount in /admin clears
 * stripe_price_id and a new Stripe price is created on the next checkout, while
 * existing subscribers keep the price they signed up for.
 */
export async function ensureStripePrice(plan: Pick<Plan, 'id' | 'name'>, price: PlanPrice): Promise<string> {
  if (price.stripe_price_id) return price.stripe_price_id
  const stripe = getStripe()
  const admin = createAdminClient()

  const productId = `snipforce_${plan.id}${PRODUCT_SUFFIX[price.kind]}`
  try {
    await stripe.products.retrieve(productId)
  } catch {
    await stripe.products.create({ id: productId, name: PRODUCT_NAME[price.kind](plan.name), metadata: { plan_id: plan.id, kind: price.kind } })
  }

  const created = await stripe.prices.create(
    {
      product: productId,
      currency: price.currency,
      unit_amount: price.amount_cents,
      recurring: { interval: 'month', interval_count: price.interval_months },
      tax_behavior: 'exclusive',
      metadata: { plan_id: plan.id, kind: price.kind, plan_price_id: price.id },
    },
    // two simultaneous checkouts must not create two Stripe prices for the same row
    { idempotencyKey: `price_${price.id}_${price.amount_cents}` },
  )

  await admin.from('plan_prices').update({ stripe_price_id: created.id }).eq('id', price.id).is('stripe_price_id', null)
  return created.id
}

/** Find or create the Stripe customer for a salon owner. */
export async function ensureCustomer(ownerId: string, email: string, name?: string | null): Promise<string> {
  const admin = createAdminClient()
  const { data: existing } = await admin.from('subscriptions').select('stripe_customer_id').eq('owner_id', ownerId).maybeSingle()
  if (existing?.stripe_customer_id) return existing.stripe_customer_id

  const customer = await getStripe().customers.create(
    { email, name: name ?? undefined, metadata: { owner_id: ownerId } },
    { idempotencyKey: `customer_${ownerId}` },
  )
  await admin.from('subscriptions').upsert({ owner_id: ownerId, stripe_customer_id: customer.id, status: 'incomplete' }, { onConflict: 'owner_id' })
  return customer.id
}

export function mapStatus(s: Stripe.Subscription.Status): string {
  switch (s) {
    case 'active': return 'active'
    case 'trialing': return 'trialing'
    case 'past_due': return 'past_due'              // Stripe is retrying the card; access continues with a banner
    case 'unpaid':
    case 'paused': return 'unpaid'                   // retries exhausted / trial ended without payment: billing page
    case 'canceled':
    case 'incomplete_expired': return 'canceled'
    default: return 'incomplete'                     // first payment needs action
  }
}

const kindOf = (item: Stripe.SubscriptionItem): PriceKind => {
  const k = item.price.metadata?.kind
  return k === 'extra_branch' || k === 'extra_staff' ? k : 'base'
}

/** Read plan + add-on quantities from a Stripe subscription. */
export function readItems(sub: Stripe.Subscription) {
  let planId: string | null = null
  let intervalMonths: number | null = null
  let extraBranches = 0
  let extraStaff = 0
  let mrrCents = 0
  let periodEnd: number | null = null
  let currency: string | null = null
  for (const item of sub.items.data) {
    const qty = item.quantity ?? 1
    const months = item.price.recurring?.interval === 'year'
      ? 12 * (item.price.recurring.interval_count ?? 1)
      : (item.price.recurring?.interval_count ?? 1)
    mrrCents += Math.round(((item.price.unit_amount ?? 0) * qty) / months)
    currency = item.price.currency
    periodEnd = Math.max(periodEnd ?? 0, item.current_period_end ?? 0)
    const kind = kindOf(item)
    if (kind === 'extra_branch') extraBranches += qty
    else if (kind === 'extra_staff') extraStaff += qty
    else { planId = item.price.metadata?.plan_id ?? planId; intervalMonths = months }
  }
  return { planId, intervalMonths, extraBranches, extraStaff, mrrCents, periodEnd, currency }
}

/**
 * Single source of truth for turning a Stripe subscription into account state.
 * Called from the webhook, after checkout, after plan changes and by the daily
 * reconcile job. Idempotent, and safe against out-of-order or duplicate events.
 */
export async function syncSubscription(sub: Stripe.Subscription, admin: SupabaseClient = createAdminClient()) {
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id

  let ownerId = (sub.metadata?.owner_id as string | undefined) || null
  const { data: row } = await admin
    .from('subscriptions')
    .select('owner_id, stripe_subscription_id, status, trial_used')
    .eq(ownerId ? 'owner_id' : 'stripe_customer_id', ownerId ?? customerId)
    .maybeSingle()
  ownerId = ownerId ?? row?.owner_id ?? null
  if (!ownerId) throw new Error(`No owner for Stripe customer ${customerId}`)

  const status = mapStatus(sub.status)

  // Another subscription is already on file for this business.
  if (row?.stripe_subscription_id && row.stripe_subscription_id !== sub.id) {
    // A late event about an old, ended subscription must not overwrite the current one.
    if (!isLive(status)) return { ownerId, status: row.status as string, planId: null, ignored: 'stale' as const }
    if (isLive(row.status)) {
      const current = await getStripe().subscriptions.retrieve(row.stripe_subscription_id).catch(() => null)
      if (current && isLive(mapStatus(current.status))) {
        // Two live subscriptions = a duplicate signup (e.g. two checkout tabs). Keep the first,
        // cancel the newcomer immediately and refund anything it charged, so nobody pays twice.
        await cancelDuplicate(sub)
        return { ownerId, status: row.status as string, planId: null, ignored: 'duplicate' as const }
      }
    }
  }

  const { planId, intervalMonths, extraBranches, extraStaff, mrrCents, periodEnd, currency } = readItems(sub)

  // Link to pay the open invoice after a failed payment (shown on the billing page)
  let latestInvoiceUrl: string | null = null
  if (status === 'past_due' || status === 'unpaid' || status === 'incomplete') {
    const li = sub.latest_invoice
    try {
      const inv = typeof li === 'string' ? await getStripe().invoices.retrieve(li) : li
      if (inv && inv.status === 'open') latestInvoiceUrl = inv.hosted_invoice_url ?? null
    } catch { /* best effort */ }
  }

  const { error: subErr } = await admin.from('subscriptions').upsert(
    {
      owner_id: ownerId,
      stripe_customer_id: customerId,
      stripe_subscription_id: sub.id,
      plan_id: planId,
      interval_months: intervalMonths,
      currency,
      status,
      extra_branches: extraBranches,
      extra_staff: extraStaff,
      mrr_cents: ['active', 'past_due'].includes(status) ? mrrCents : 0,
      current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
      trial_used: !!(row?.trial_used || sub.trial_end),
      cancel_at_period_end: sub.cancel_at_period_end || !!sub.cancel_at,
      canceled_at: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
      latest_invoice_url: latestInvoiceUrl,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'owner_id' },
  )
  // Never fail silently: an error here makes the webhook return 500 so Stripe retries
  if (subErr) throw new Error(`subscriptions upsert failed: ${subErr.message}`)

  // Apply entitlements from the plan + purchased add-ons
  const update: Record<string, unknown> = { subscription_status: status, billing_mode: 'stripe' }
  if (planId) {
    const { data: plan } = await admin.from('plans').select('id, max_branches, max_staff, modules').eq('id', planId).maybeSingle()
    if (plan) {
      update.plan_id = plan.id
      update.max_branches = plan.max_branches == null ? null : plan.max_branches + extraBranches
      update.max_staff = plan.max_staff == null ? null : plan.max_staff + extraStaff
      update.enabled_modules = plan.modules
    }
  }
  if (status === 'trialing' && sub.trial_end) update.trial_ends_at = new Date(sub.trial_end * 1000).toISOString()
  else if (status === 'active') update.trial_ends_at = null
  const { error: profErr } = await admin.from('profiles').update(update).eq('id', ownerId)
  if (profErr) throw new Error(`profile update failed: ${profErr.message}`)

  return { ownerId, status, planId }
}

async function cancelDuplicate(sub: Stripe.Subscription) {
  const stripe = getStripe()
  await stripe.subscriptions.cancel(sub.id, { invoice_now: false, prorate: false }).catch(() => null)
  // refund what the duplicate charged (nothing during a trial)
  const li = sub.latest_invoice
  const invoiceId = typeof li === 'string' ? li : li?.id
  if (!invoiceId) return
  try {
    const payments = await stripe.invoicePayments.list({ invoice: invoiceId, status: 'paid' })
    for (const p of payments.data) {
      const pi = p.payment?.payment_intent
      const piId = typeof pi === 'string' ? pi : pi?.id
      if (piId) await stripe.refunds.create({ payment_intent: piId, reason: 'duplicate' }, { idempotencyKey: `dup_refund_${piId}` })
    }
  } catch (e) {
    console.error('[billing] duplicate refund failed — refund manually in Stripe', sub.id, e)
  }
}

export async function recordInvoice(inv: Stripe.Invoice, admin: SupabaseClient = createAdminClient()) {
  const customerId = typeof inv.customer === 'string' ? inv.customer : inv.customer?.id
  let ownerId: string | null = (inv.parent?.subscription_details?.metadata?.owner_id as string | undefined) ?? null
  if (!ownerId && customerId) {
    const { data } = await admin.from('subscriptions').select('owner_id').eq('stripe_customer_id', customerId).maybeSingle()
    ownerId = data?.owner_id ?? null
  }
  const { error } = await admin.from('billing_invoices').upsert({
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
  if (error) throw new Error(`invoice record failed: ${error.message}`)
  return ownerId
}

/** A refund issued in Stripe (dashboard or duplicate guard): note it on the invoice. */
export async function recordRefund(charge: Stripe.Charge, admin: SupabaseClient = createAdminClient()) {
  const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id
  if (!pi) return null
  const payments = await getStripe().invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: pi } })
  const invoiceRef = payments.data[0]?.invoice
  const invoiceId = typeof invoiceRef === 'string' ? invoiceRef : invoiceRef?.id
  if (!invoiceId) return null
  const { data } = await admin.from('billing_invoices').update({ amount_refunded_cents: charge.amount_refunded }).eq('id', invoiceId).select('owner_id').maybeSingle()
  return (data?.owner_id as string | undefined) ?? null
}

/**
 * Customer portal limited to what is safe to self-serve there: card, billing
 * details, invoices and cancel-at-period-end. Plan and add-on changes happen in
 * SnipForce, where usage is checked and the charge is previewed first.
 */
export async function ensurePortalConfiguration(admin: SupabaseClient = createAdminClient()): Promise<string> {
  const { data } = await admin.from('billing_config').select('value').eq('key', 'portal_configuration_v1').maybeSingle()
  if (data?.value) return data.value
  const cfg = await getStripe().billingPortal.configurations.create({
    business_profile: { headline: 'Manage your SnipForce subscription', privacy_policy_url: `${siteUrl()}/legal/privacy`, terms_of_service_url: `${siteUrl()}/legal/terms` },
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'address', 'name', 'tax_id'] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end', cancellation_reason: { enabled: true, options: ['too_expensive', 'missing_features', 'switched_service', 'unused', 'other'] } },
      subscription_update: { enabled: false },
    },
  })
  await admin.from('billing_config').upsert({ key: 'portal_configuration_v1', value: cfg.id, updated_at: new Date().toISOString() })
  return cfg.id
}

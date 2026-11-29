import { NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensureStripePrice, getStripe, readItems, stripeConfigured, syncSubscription, LIVE_STATUSES } from '@/lib/billing/stripe'
import { priceFor, quote, type Plan, type PriceKind } from '@/lib/billing/plans'

/**
 * POST { planId, months, locations, staff, preview?: true }
 * Changes the owner's live subscription: plan, billing period, extra locations, extra staff.
 *
 * Billing rules (no surprises, no double charges):
 *  - During the free trial nothing is charged; the new price applies when the trial ends.
 *  - Upgrades (higher recurring amount, or a new billing period) are prorated and charged
 *    immediately. If that payment fails, the subscription is NOT changed (pending_if_incomplete),
 *    so nobody gets more capacity without paying for it.
 *  - Downgrades are prorated as a credit on the next invoice. Usage must fit the new limits.
 *  - preview: true returns what would be charged today and the new recurring amount,
 *    computed by Stripe itself, without changing anything.
 */
export async function POST(request: Request) {
  if (!stripeConfigured()) return NextResponse.json({ error: 'Payments are not configured yet.' }, { status: 503 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })
  const { data: access } = await supabase.rpc('get_account_access').maybeSingle<{ is_owner: boolean }>()
  if (!access?.is_owner) return NextResponse.json({ error: 'Only the account owner can manage billing.' }, { status: 403 })

  const body = (await request.json().catch(() => ({}))) as { planId?: string; months?: number; locations?: number; staff?: number; preview?: boolean }
  const months = Number(body.months)
  if (![1, 6, 12].includes(months)) return NextResponse.json({ error: 'Invalid billing period' }, { status: 400 })

  const admin = createAdminClient()
  const [{ data: plan }, { data: row }, branchCount, staffCount] = await Promise.all([
    admin.from('plans').select('*, plan_prices(*)').eq('id', body.planId ?? '').eq('is_active', true).maybeSingle<Plan>(),
    admin.from('subscriptions').select('stripe_subscription_id, status').eq('owner_id', user.id).maybeSingle(),
    admin.from('branches').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
    admin.from('staff').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_active', true),
  ])
  if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 404 })
  if (plan.contact_sales) return NextResponse.json({ error: 'This plan is set up with our team — please talk to sales.' }, { status: 400 })
  if (!row?.stripe_subscription_id || !(LIVE_STATUSES as readonly string[]).includes(row.status)) {
    return NextResponse.json({ error: 'No active subscription to change.' }, { status: 409 })
  }

  const locations = Math.max(1, Math.floor(Number(body.locations) || 1))
  const staff = Math.max(1, Math.floor(Number(body.staff) || 1))
  const usedBranches = branchCount.count ?? 0
  const usedStaff = staffCount.count ?? 0
  if (locations < usedBranches) return NextResponse.json({ error: `You have ${usedBranches} locations. Remove some first, or keep at least ${usedBranches}.` }, { status: 400 })
  if (staff < usedStaff) return NextResponse.json({ error: `You have ${usedStaff} active staff. Deactivate some first, or keep at least ${usedStaff}.` }, { status: 400 })

  const stripe = getStripe()
  const sub = await stripe.subscriptions.retrieve(row.stripe_subscription_id)
  const currency = sub.items.data[0]?.price.currency ?? 'usd'
  const q = quote(plan, months, locations, staff, currency)
  if (!q.fits) {
    const msg = q.reason === 'locations' ? `${plan.name} doesn’t include ${locations} locations.`
      : q.reason === 'staff' ? `${plan.name} doesn’t include ${staff} staff.`
      : q.reason === 'too_large' ? 'For a business this size, please talk to sales.'
      : `This billing period isn’t available in ${currency.toUpperCase()} for this plan.`
    return NextResponse.json({ error: msg }, { status: 400 })
  }

  // Desired items, by kind
  const want: Record<PriceKind, { price: string; quantity: number } | null> = {
    base: { price: await ensureStripePrice(plan, priceFor(plan, months, currency)!), quantity: 1 },
    extra_branch: q.extraBranches > 0 ? { price: await ensureStripePrice(plan, priceFor(plan, months, currency, 'extra_branch')!), quantity: q.extraBranches } : null,
    extra_staff: q.extraStaff > 0 ? { price: await ensureStripePrice(plan, priceFor(plan, months, currency, 'extra_staff')!), quantity: q.extraStaff } : null,
  }
  const items: Stripe.SubscriptionUpdateParams.Item[] = []
  const seen = new Set<PriceKind>()
  for (const it of sub.items.data) {
    const k = (it.price.metadata?.kind as PriceKind) || 'base'
    const kind: PriceKind = k === 'extra_branch' || k === 'extra_staff' ? k : 'base'
    if (seen.has(kind)) { items.push({ id: it.id, deleted: true }); continue }   // tidy any stray duplicates
    seen.add(kind)
    const w = want[kind]
    if (!w) items.push({ id: it.id, deleted: true })
    else if (it.price.id !== w.price || (it.quantity ?? 1) !== w.quantity) items.push({ id: it.id, price: w.price, quantity: w.quantity })
  }
  for (const kind of ['base', 'extra_branch', 'extra_staff'] as PriceKind[]) {
    if (!seen.has(kind) && want[kind]) items.push(want[kind]!)
  }
  if (items.length === 0) return NextResponse.json({ unchanged: true, dueTodayCents: 0, recurringCents: q.totalCents, currency })

  const current = readItems(sub)
  const trialing = sub.status === 'trialing'
  const newMonthly = q.totalCents / months
  const intervalChange = current.intervalMonths !== months
  const increase = intervalChange || newMonthly > current.mrrCents + 0.5
  const proration_behavior: Stripe.SubscriptionUpdateParams.ProrationBehavior = trialing ? 'none' : increase ? 'always_invoice' : 'create_prorations'
  const prorationDate = Math.floor(Date.now() / 1000)

  if (body.preview) {
    let dueTodayCents = 0
    if (!trialing && increase) {
      const inv = await stripe.invoices.createPreview({
        customer: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
        subscription: sub.id,
        subscription_details: { items, proration_behavior, proration_date: prorationDate },
      })
      dueTodayCents = inv.amount_due
    }
    return NextResponse.json({
      dueTodayCents, recurringCents: q.totalCents, months, currency, trialing,
      trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
      creditNextInvoice: !trialing && !increase,
    })
  }

  try {
    const updated = await stripe.subscriptions.update(
      sub.id,
      {
        items,
        proration_behavior,
        proration_date: prorationDate,
        ...(increase && !trialing ? { payment_behavior: 'pending_if_incomplete' as const } : {}),
        expand: ['latest_invoice'],
      },
      { idempotencyKey: `change_${sub.id}_${plan.id}_${months}_${q.extraBranches}_${q.extraStaff}_${Math.floor(Date.now() / 60000)}` },
    )
    if (updated.pending_update) {
      return NextResponse.json({ error: 'Your card was declined, so your plan wasn’t changed. Update your card under “Manage billing” and try again.' }, { status: 402 })
    }
    await syncSubscription(updated, admin)
    return NextResponse.json({ ok: true })
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Could not change your plan'
    console.error('[billing] change failed', msg)
    return NextResponse.json({ error: /card|declin|payment/i.test(msg) ? 'Your card was declined, so your plan wasn’t changed. Update your card under “Manage billing” and try again.' : 'Could not change your plan. Please try again or contact support.' }, { status: 400 })
  }
}

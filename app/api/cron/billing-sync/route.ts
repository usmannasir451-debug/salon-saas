import { NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe, stripeConfigured, syncSubscription } from '@/lib/billing/stripe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Daily safety net: re-reads every non-ended subscription from Stripe and applies it,
 * so a webhook that never arrived can't leave an account with the wrong access
 * (paid access after cancellation, or a paying customer locked out).
 * Called once a day by Supabase pg_cron (SETUP.md §11) with `Authorization: Bearer <CRON_SECRET>`.
 */
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const got = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const a = Buffer.from(got)
  const b = Buffer.from(secret)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

async function run(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!stripeConfigured()) return NextResponse.json({ error: 'Stripe is not configured' }, { status: 503 })

  const admin = createAdminClient()
  const { data: rows, error } = await admin
    .from('subscriptions')
    .select('owner_id, stripe_subscription_id, status')
    .not('stripe_subscription_id', 'is', null)
    .in('status', ['trialing', 'active', 'past_due', 'unpaid', 'incomplete'])
    .limit(1000)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const stripe = getStripe()
  let changed = 0
  const failures: string[] = []
  for (const r of rows ?? []) {
    try {
      const sub = await stripe.subscriptions.retrieve(r.stripe_subscription_id!, { expand: ['latest_invoice'] })
      const res = await syncSubscription(sub, admin)
      if (res.status !== r.status) changed++
    } catch (e) {
      failures.push(`${r.owner_id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  if (failures.length) console.error('[billing-sync] failures', failures)
  return NextResponse.json({ checked: rows?.length ?? 0, changed, failed: failures.length })
}

export const GET = run
export const POST = run

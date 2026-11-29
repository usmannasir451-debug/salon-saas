import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensurePortalConfiguration, getStripe, siteUrl, stripeConfigured } from '@/lib/billing/stripe'

/** POST → Stripe Customer Portal (card, billing details, invoices, cancel at period end). Plan changes happen in SnipForce. */
export async function POST() {
  if (!stripeConfigured()) return NextResponse.json({ error: 'Payments are not configured yet.' }, { status: 503 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in first.' }, { status: 401 })

  const { data: access } = await supabase.rpc('get_account_access').maybeSingle<{ is_owner: boolean }>()
  if (!access?.is_owner) return NextResponse.json({ error: 'Only the account owner can manage billing.' }, { status: 403 })

  const admin = createAdminClient()
  const { data: sub } = await admin
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('owner_id', user.id)
    .maybeSingle()
  if (!sub?.stripe_customer_id) return NextResponse.json({ error: 'No billing account yet — choose a plan first.' }, { status: 404 })

  const session = await getStripe().billingPortal.sessions.create({
    customer: sub.stripe_customer_id,
    configuration: await ensurePortalConfiguration(admin),
    return_url: `${siteUrl()}/billing`,
  })
  return NextResponse.json({ url: session.url })
}

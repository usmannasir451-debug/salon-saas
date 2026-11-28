import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe, stripeConfigured, syncSubscription } from '@/lib/billing/stripe'
import { accessState, type AccountAccess } from '@/lib/billing/access'
import type { Plan } from '@/lib/billing/plans'
import BillingClient from './BillingClient'

export const metadata = { title: 'Plan & billing' }
export const dynamic = 'force-dynamic'

export default async function BillingPage({ searchParams }: { searchParams: Promise<{ checkout?: string; session_id?: string }> }) {
  const { checkout, session_id } = await searchParams
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login?next=/billing')

  const { data: access } = await supabase.rpc('get_account_access').maybeSingle<AccountAccess>()
  if (!access?.is_owner) redirect('/dashboard')

  const admin = createAdminClient()

  // Returning from Stripe Checkout: reconcile immediately instead of waiting for the webhook
  if (checkout === 'success' && session_id && stripeConfigured()) {
    try {
      const session = await getStripe().checkout.sessions.retrieve(session_id, { expand: ['subscription'] })
      if (session.client_reference_id === user.id && session.subscription && typeof session.subscription !== 'string') {
        await syncSubscription(session.subscription, admin)
      }
    } catch (e) {
      console.error('[billing] checkout reconcile failed', e)
    }
  }

  const [profileRes, subRes, plansRes, invoicesRes, countsRes] = await Promise.all([
    admin.from('profiles').select('salon_name, salon_currency, plan_id, subscription_status, billing_mode, trial_ends_at, max_branches, max_staff').eq('id', user.id).single(),
    admin.from('subscriptions').select('*').eq('owner_id', user.id).maybeSingle(),
    admin.from('plans').select('*, plan_prices(*)').eq('is_active', true).eq('is_public', true).order('sort_order'),
    admin.from('billing_invoices').select('id, number, status, currency, amount_paid_cents, amount_due_cents, hosted_invoice_url, invoice_pdf, created_at').eq('owner_id', user.id).order('created_at', { ascending: false }).limit(24),
    Promise.all([
      admin.from('branches').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
      admin.from('staff').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_active', true),
    ]),
  ])

  const profile = profileRes.data!
  const state = accessState({ subscription_status: profile.subscription_status, billing_mode: profile.billing_mode, trial_ends_at: profile.trial_ends_at })

  return (
    <BillingClient
      plans={(plansRes.data ?? []) as Plan[]}
      profile={profile}
      subscription={subRes.data}
      invoices={invoicesRes.data ?? []}
      usage={{ branches: countsRes[0].count ?? 0, staff: countsRes[1].count ?? 0 }}
      state={state}
      checkoutResult={checkout ?? null}
      paymentsEnabled={stripeConfigured()}
      intendedPlan={(user.user_metadata?.intended_plan as string | undefined) ?? null}
      intendedMonths={Number(user.user_metadata?.intended_months) || 12}
    />
  )
}

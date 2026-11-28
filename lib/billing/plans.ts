import { createClient as createSbClient } from '@supabase/supabase-js'

export type PlanPrice = {
  id: string
  plan_id: string
  kind: 'base' | 'extra_branch'
  currency: string
  interval_months: 1 | 6 | 12
  amount_cents: number
  stripe_price_id: string | null
  is_active: boolean
}

export type Plan = {
  id: string
  name: string
  tagline: string | null
  description: string | null
  max_branches: number | null
  max_staff: number | null
  extra_branch_allowed: boolean
  modules: string[]
  features: string[]
  highlight: boolean
  is_public: boolean
  is_active: boolean
  sort_order: number
  trial_days: number
  plan_prices: PlanPrice[]
}

export const INTERVALS: { months: 1 | 6 | 12; label: string; short: string }[] = [
  { months: 1, label: 'Monthly', short: '/mo' },
  { months: 6, label: 'Every 6 months', short: '/6 mo' },
  { months: 12, label: 'Annually', short: '/yr' },
]

/** Public catalogue, readable without login (RLS allows anon select on active public plans). */
export async function getPublicPlans(): Promise<Plan[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return []
  const sb = createSbClient(url, key, { auth: { persistSession: false } })
  const { data, error } = await sb
    .from('plans')
    .select('*, plan_prices(*)')
    .eq('is_active', true)
    .eq('is_public', true)
    .order('sort_order')
  if (error) {
    console.error('[getPublicPlans]', error.message)
    return []
  }
  return (data ?? []) as Plan[]
}

export function priceFor(plan: Plan, months: number, currency = 'usd', kind: 'base' | 'extra_branch' = 'base') {
  return plan.plan_prices.find(
    (p) => p.is_active && p.kind === kind && p.interval_months === months && p.currency === currency.toLowerCase(),
  )
}

/** Monthly-equivalent amount, for "$X/mo billed annually" displays and MRR. */
export function monthlyEquivalent(price: Pick<PlanPrice, 'amount_cents' | 'interval_months'>): number {
  return price.amount_cents / price.interval_months
}

/** Savings vs paying monthly for the same period, as a whole percentage. */
export function savingsPct(plan: Plan, months: number, currency = 'usd'): number {
  const monthly = priceFor(plan, 1, currency)
  const p = priceFor(plan, months, currency)
  if (!monthly || !p || months === 1) return 0
  return Math.round((1 - p.amount_cents / (monthly.amount_cents * months)) * 100)
}

export function formatCents(cents: number, currency = 'usd', locale = 'en-US'): string {
  const v = cents / 100
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: v % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(v)
}

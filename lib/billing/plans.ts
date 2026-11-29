import { createClient as createSbClient } from '@supabase/supabase-js'

export type PriceKind = 'base' | 'extra_branch' | 'extra_staff'

export type PlanPrice = {
  id: string
  plan_id: string
  kind: PriceKind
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
  extra_staff_allowed: boolean
  /** Custom pricing: no self-serve checkout, "Talk to sales" instead */
  contact_sales: boolean
  recommend_min_branches: number | null
  recommend_min_staff: number | null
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

export function priceFor(plan: Plan, months: number, currency = 'usd', kind: PriceKind = 'base') {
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

// ─── Quotes & recommendations (pricing page, calculator, billing page, checkout) ──
// One implementation everywhere, so what a customer is shown is exactly what the
// server charges.

export type Quote = {
  plan: Plan
  fits: boolean
  /** why it doesn't fit, when it doesn't */
  reason?: string
  months: number
  extraBranches: number
  extraStaff: number
  baseCents: number
  extraBranchCents: number   // per location, per period
  extraStaffCents: number    // per staff member, per period
  totalCents: number         // per billing period
  perMonthCents: number
  includedBranches: number | null
  includedStaff: number | null
}

export function quote(plan: Plan, months: number, locations: number, staff: number, currency = 'usd'): Quote {
  const locs = Math.max(1, Math.floor(locations || 1))
  const people = Math.max(1, Math.floor(staff || 1))
  const base = priceFor(plan, months, currency)
  const ebp = priceFor(plan, months, currency, 'extra_branch')
  const esp = priceFor(plan, months, currency, 'extra_staff')
  const extraBranches = plan.max_branches == null ? 0 : Math.max(0, locs - plan.max_branches)
  const extraStaff = plan.max_staff == null ? 0 : Math.max(0, people - plan.max_staff)
  const q: Quote = {
    plan, fits: true, months, extraBranches, extraStaff,
    baseCents: base?.amount_cents ?? 0,
    extraBranchCents: ebp?.amount_cents ?? 0,
    extraStaffCents: esp?.amount_cents ?? 0,
    totalCents: 0, perMonthCents: 0,
    includedBranches: plan.max_branches, includedStaff: plan.max_staff,
  }
  if (plan.contact_sales) return { ...q, fits: false, reason: 'contact_sales' }
  if (!base) return { ...q, fits: false, reason: 'no_price' }
  if (extraBranches > 0 && (!plan.extra_branch_allowed || !ebp)) return { ...q, fits: false, reason: 'locations' }
  if (extraStaff > 0 && (!plan.extra_staff_allowed || !esp)) return { ...q, fits: false, reason: 'staff' }
  if (extraBranches > MAX_ADDON || extraStaff > MAX_ADDON) return { ...q, fits: false, reason: 'too_large' }
  const total = q.baseCents + extraBranches * q.extraBranchCents + extraStaff * q.extraStaffCents
  return { ...q, totalCents: total, perMonthCents: Math.round(total / months) }
}

/** Most add-ons one self-serve subscription may carry; above this, talk to sales. */
export const MAX_ADDON = 50

export type Recommendation =
  | { kind: 'self_serve'; quote: Quote }
  | { kind: 'contact'; plan: Plan | null }

export function recommend(plans: Plan[], months: number, locations: number, staff: number, currency = 'usd'): Recommendation {
  const sales = plans.filter((p) => p.contact_sales && p.is_active)
  const triggered = sales.find((p) =>
    (p.recommend_min_branches != null && locations >= p.recommend_min_branches) ||
    (p.recommend_min_staff != null && staff >= p.recommend_min_staff))
  if (triggered) return { kind: 'contact', plan: triggered }
  const fitting = plans
    .filter((p) => !p.contact_sales && p.is_active)
    .map((p) => quote(p, months, locations, staff, currency))
    .filter((q) => q.fits)
    .sort((a, b) => a.totalCents - b.totalCents || a.plan.sort_order - b.plan.sort_order)
  if (fitting.length) return { kind: 'self_serve', quote: fitting[0] }
  return { kind: 'contact', plan: sales[0] ?? null }
}

'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Check, CreditCard, ExternalLink, Loader2, Minus, Plus, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Plan } from '@/lib/billing/plans'
import { INTERVALS, formatCents, priceFor, savingsPct } from '@/lib/billing/plans'
import type { AccessState } from '@/lib/billing/access'

type Sub = {
  plan_id: string | null; status: string; interval_months: number | null; currency: string | null
  current_period_end: string | null; cancel_at_period_end: boolean; extra_branches: number; stripe_subscription_id: string | null
} | null

type Invoice = { id: string; number: string | null; status: string | null; currency: string | null; amount_paid_cents: number | null; amount_due_cents: number | null; hosted_invoice_url: string | null; invoice_pdf: string | null; created_at: string }

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  active: { text: 'Active', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  trialing: { text: 'Free trial', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  past_due: { text: 'Payment failed', cls: 'bg-red-50 text-red-700 border-red-200' },
  canceled: { text: 'Cancelled', cls: 'bg-gray-100 text-gray-700 border-gray-200' },
  incomplete: { text: 'Incomplete', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  suspended: { text: 'Suspended', cls: 'bg-red-50 text-red-700 border-red-200' },
}

export default function BillingClient(props: {
  plans: Plan[]
  profile: { salon_name: string | null; plan_id: string | null; subscription_status: string; billing_mode: string; trial_ends_at: string | null; max_branches: number | null; max_staff: number | null }
  subscription: Sub
  invoices: Invoice[]
  usage: { branches: number; staff: number }
  state: AccessState
  checkoutResult: string | null
  paymentsEnabled: boolean
  intendedPlan: string | null
  intendedMonths: number
}) {
  const { plans, profile, subscription, invoices, usage, state, checkoutResult, paymentsEnabled } = props
  const hasLiveSub = !!subscription?.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(subscription.status)
  const [months, setMonths] = useState<number>([1, 6, 12].includes(props.intendedMonths) ? props.intendedMonths : 12)
  const [extra, setExtra] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const currentPlan = plans.find((p) => p.id === (subscription?.plan_id ?? profile.plan_id))
  const status = STATUS_LABEL[profile.subscription_status] ?? STATUS_LABEL.incomplete

  async function go(endpoint: string, body?: object, key = endpoint) {
    setBusy(key)
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
      const json = await res.json()
      if (json.url) { window.location.href = json.url; return }
      if (json.portal) return go('/api/billing/portal', undefined, 'portal')
      toast.error(json.error ?? 'Something went wrong')
    } catch {
      toast.error('Network error — please try again')
    }
    setBusy(null)
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 lg:px-8">
      <h1 className="text-2xl font-bold text-gray-900">Plan & billing</h1>
      <p className="mt-1 text-sm text-gray-500">Manage your SnipForce subscription, payment method and invoices.</p>

      {checkoutResult === 'success' && (
        <div className="mt-5 flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
          <div><p className="font-semibold">Thank you — your subscription is set up.</p><p>A receipt is on its way to your email. If your plan doesn’t show below yet, refresh in a few seconds.</p></div>
        </div>
      )}
      {checkoutResult === 'cancelled' && <div className="mt-5 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">Checkout was cancelled — nothing was charged.</div>}
      {state.kind === 'blocked' && state.reason !== 'suspended' && (
        <div className="mt-5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {state.reason === 'trial_expired' ? 'Your free trial has ended. Choose a plan to keep using SnipForce — all your data is safe.' : 'Your subscription is not active. Choose a plan to restore access — all your data is safe.'}
        </div>
      )}

      {/* Current plan */}
      <section className="mt-6 grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-white p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-gray-900">{profile.billing_mode === 'manual' ? 'Managed account' : currentPlan ? `${currentPlan.name} plan` : 'No plan selected'}</h2>
            <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', status.cls)}>{status.text}</span>
            {subscription?.cancel_at_period_end && <span className="rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs text-gray-600">Ends at period end</span>}
          </div>
          <p className="mt-2 text-sm text-gray-500">
            {profile.billing_mode === 'manual' && 'Your account is billed directly by our team. Contact support to make changes, or choose a plan below to switch to card billing.'}
            {profile.billing_mode !== 'manual' && state.kind === 'trial' && `${state.daysLeft} day${state.daysLeft === 1 ? '' : 's'} left in your trial. Subscribe any time — you won’t be charged until the trial ends.`}
            {hasLiveSub && subscription?.current_period_end && `${subscription.cancel_at_period_end ? 'Access ends' : 'Renews'} on ${new Date(subscription.current_period_end).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}${subscription.interval_months ? ` · billed ${INTERVALS.find((i) => i.months === subscription.interval_months)?.label.toLowerCase()}` : ''}.`}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div><dt className="text-xs text-gray-500">Locations</dt><dd className="text-sm font-semibold text-gray-900">{usage.branches} / {profile.max_branches ?? 'Unlimited'}</dd></div>
            <div><dt className="text-xs text-gray-500">Active staff</dt><dd className="text-sm font-semibold text-gray-900">{usage.staff} / {profile.max_staff ?? 'Unlimited'}</dd></div>
            {subscription?.extra_branches ? <div><dt className="text-xs text-gray-500">Extra locations</dt><dd className="text-sm font-semibold text-gray-900">{subscription.extra_branches}</dd></div> : null}
          </dl>
        </div>
        <div className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900"><CreditCard className="h-4 w-4 text-gray-400" /> Payment details</h2>
            <p className="mt-2 text-sm text-gray-500">Update your card, change plan or billing period, download receipts, or cancel — securely through Stripe.</p>
          </div>
          <button disabled={!subscription || !paymentsEnabled || busy !== null} onClick={() => go('/api/billing/portal', undefined, 'portal')} className="mt-4 inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-gray-200 px-4 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50">
            {busy === 'portal' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />} Manage billing
          </button>
        </div>
      </section>

      {/* Plan picker */}
      {!hasLiveSub && (
        <section className="mt-10">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-gray-900">Choose your plan</h2>
              <p className="text-sm text-gray-500">Every plan includes all updates, secure cloud hosting and support. No setup fees.</p>
            </div>
            <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-lg border border-gray-200 bg-white p-1">
              {INTERVALS.map((i) => {
                const save = plans[0] ? savingsPct(plans[0], i.months) : 0
                return (
                  <button key={i.months} role="radio" aria-checked={months === i.months} onClick={() => setMonths(i.months)} className={cn('rounded-md px-3 py-1.5 text-sm font-medium', months === i.months ? 'bg-gray-900 text-white' : 'text-gray-600 hover:text-gray-900')}>
                    {i.label}{save > 0 && <span className={cn('ml-1.5 text-xs', months === i.months ? 'text-emerald-300' : 'text-emerald-600')}>−{save}%</span>}
                  </button>
                )
              })}
            </div>
          </div>

          {!paymentsEnabled && <p className="mt-4 rounded-lg bg-gray-50 p-3 text-sm text-gray-600">Online payments are being switched on. Contact support to subscribe in the meantime.</p>}

          <div className="mt-5 grid gap-4 md:grid-cols-3">
            {plans.map((plan) => {
              const p = priceFor(plan, months)
              const extraPrice = priceFor(plan, months, 'usd', 'extra_branch')
              if (!p) return null
              const fits = (plan.max_staff == null || usage.staff <= plan.max_staff) && (plan.max_branches == null || usage.branches <= plan.max_branches + (plan.extra_branch_allowed ? extra : 0))
              const recommended = props.intendedPlan ? plan.id === props.intendedPlan : plan.highlight
              return (
                <div key={plan.id} className={cn('flex flex-col rounded-xl border bg-white p-5', recommended ? 'border-primary ring-1 ring-primary' : 'border-gray-200')}>
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold text-gray-900">{plan.name}</h3>
                    {recommended && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{props.intendedPlan ? 'Your choice' : 'Most popular'}</span>}
                  </div>
                  <p className="mt-1 text-sm text-gray-500">{plan.tagline}</p>
                  <p className="mt-4"><span className="text-3xl font-bold text-gray-900">{formatCents(p.amount_cents / months)}</span><span className="text-sm text-gray-500">/mo</span></p>
                  <p className="text-xs text-gray-500">{months === 1 ? 'Billed monthly' : `${formatCents(p.amount_cents)} billed every ${months} months`}</p>
                  <ul className="mt-4 flex-1 space-y-2 text-sm text-gray-700">
                    {plan.features.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{f}</li>)}
                  </ul>
                  {plan.extra_branch_allowed && extraPrice && (
                    <div className="mt-4 flex items-center justify-between rounded-lg bg-gray-50 px-3 py-2 text-sm">
                      <span className="text-gray-600">Extra locations <span className="text-gray-400">({formatCents(extraPrice.amount_cents / months)}/mo each)</span></span>
                      <span className="flex items-center gap-1">
                        <button aria-label="Fewer locations" onClick={() => setExtra(Math.max(0, extra - 1))} className="flex h-7 w-7 items-center justify-center rounded-md border border-gray-200 bg-white"><Minus className="h-3 w-3" /></button>
                        <span className="w-6 text-center font-semibold">{extra}</span>
                        <button aria-label="More locations" onClick={() => setExtra(Math.min(50, extra + 1))} className="flex h-7 w-7 items-center justify-center rounded-md border border-gray-200 bg-white"><Plus className="h-3 w-3" /></button>
                      </span>
                    </div>
                  )}
                  <button
                    disabled={!paymentsEnabled || busy !== null || !fits}
                    onClick={() => go('/api/billing/checkout', { planId: plan.id, months, extraBranches: plan.extra_branch_allowed ? extra : 0 }, plan.id)}
                    className={cn('mt-5 inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold disabled:opacity-50', recommended ? 'bg-primary text-white hover:bg-primary/90' : 'border border-gray-200 text-gray-900 hover:bg-gray-50')}
                  >
                    {busy === plan.id && <Loader2 className="h-4 w-4 animate-spin" />}
                    {fits ? (state.kind === 'trial' ? `Subscribe — first charge when trial ends` : `Choose ${plan.name}`) : 'Your usage exceeds this plan'}
                  </button>
                </div>
              )
            })}
          </div>
          <p className="mt-3 text-xs text-gray-500">Prices in USD, excluding any applicable taxes. Cancel anytime from “Manage billing”.</p>
        </section>
      )}

      {/* Invoices */}
      <section className="mt-10">
        <h2 className="text-lg font-semibold text-gray-900">Invoices</h2>
        {invoices.length === 0 ? (
          <p className="mt-2 text-sm text-gray-500">No invoices yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr><th className="px-4 py-2.5 font-medium">Date</th><th className="px-4 py-2.5 font-medium">Invoice</th><th className="px-4 py-2.5 font-medium">Amount</th><th className="px-4 py-2.5 font-medium">Status</th><th /></tr></thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} className="border-t border-gray-100">
                    <td className="px-4 py-2.5">{new Date(inv.created_at).toLocaleDateString()}</td>
                    <td className="px-4 py-2.5 text-gray-600">{inv.number ?? '—'}</td>
                    <td className="px-4 py-2.5 font-medium">{formatCents((inv.status === 'paid' ? inv.amount_paid_cents : inv.amount_due_cents) ?? 0, inv.currency ?? 'usd')}</td>
                    <td className="px-4 py-2.5 capitalize">{inv.status}</td>
                    <td className="px-4 py-2.5 text-right">{(inv.hosted_invoice_url || inv.invoice_pdf) && <a href={inv.hosted_invoice_url ?? inv.invoice_pdf!} target="_blank" rel="noreferrer" className="text-primary hover:underline">View</a>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

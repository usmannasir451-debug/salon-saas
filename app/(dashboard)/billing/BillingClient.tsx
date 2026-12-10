'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { AlertTriangle, Check, CreditCard, ExternalLink, Loader2, Minus, Plus, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Plan } from '@/lib/billing/plans'
import { INTERVALS, formatCents, quote, recommend, savingsPct } from '@/lib/billing/plans'
import type { AccessState } from '@/lib/billing/access'

type Sub = {
  plan_id: string | null; status: string; interval_months: number | null; currency: string | null
  current_period_end: string | null; cancel_at_period_end: boolean; extra_branches: number; extra_staff?: number
  stripe_subscription_id: string | null; trial_end: string | null; trial_used?: boolean; latest_invoice_url?: string | null; mrr_cents?: number
} | null

type Invoice = { id: string; number: string | null; status: string | null; currency: string | null; amount_paid_cents: number | null; amount_due_cents: number | null; amount_refunded_cents?: number | null; hosted_invoice_url: string | null; invoice_pdf: string | null; created_at: string }

type Preview = { dueTodayCents: number; recurringCents: number; months: number; currency: string; trialing: boolean; trialEnd: string | null; creditNextInvoice: boolean; unchanged?: boolean }

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  active: { text: 'Active', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  trialing: { text: 'Free trial', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  past_due: { text: 'Payment failed', cls: 'bg-red-50 text-red-700 border-red-200' },
  unpaid: { text: 'Unpaid', cls: 'bg-red-50 text-red-700 border-red-200' },
  canceled: { text: 'Cancelled', cls: 'bg-gray-100 text-gray-700 border-gray-200' },
  incomplete: { text: 'Not started', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  suspended: { text: 'Suspended', cls: 'bg-red-50 text-red-700 border-red-200' },
}

const longDate = (d: string | Date) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })

function Stepper({ label, value, onChange, min }: { label: string; value: number; onChange: (v: number) => void; min: number }) {
  const set = (v: number) => onChange(Math.max(min, Math.min(500, Math.floor(v) || min)))
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-medium text-gray-700">{label}</span>
      <span className="flex items-center gap-1">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => set(value - 1)} className="flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 bg-white disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
        <input aria-label={label} type="number" min={min} value={value} onChange={(e) => set(Number(e.target.value))} className="h-8 w-14 rounded-lg border border-gray-200 text-center text-sm font-semibold" />
        <button type="button" aria-label={`More ${label.toLowerCase()}`} onClick={() => set(value + 1)} className="flex h-8 w-8 items-center justify-center rounded-lg border border-gray-200 bg-white"><Plus className="h-3.5 w-3.5" /></button>
      </span>
    </div>
  )
}

function Period({ months, setMonths, plans }: { months: number; setMonths: (m: 1 | 6 | 12) => void; plans: Plan[] }) {
  return (
    <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-lg border border-gray-200 bg-white p-1">
      {INTERVALS.map((i) => {
        const save = plans[0] ? savingsPct(plans[0], i.months) : 0
        return (
          <button key={i.months} type="button" role="radio" aria-checked={months === i.months} onClick={() => setMonths(i.months)} className={cn('rounded-md px-3 py-1.5 text-sm font-medium', months === i.months ? 'bg-gray-900 text-white' : 'text-gray-600 hover:text-gray-900')}>
            {i.label}{save > 0 && <span className={cn('ml-1.5 text-xs', months === i.months ? 'text-emerald-300' : 'text-emerald-600')}>−{save}%</span>}
          </button>
        )
      })}
    </div>
  )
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
  intendedLocations: number
  intendedStaff: number
  trialEligible: boolean
  legacyTrialEnd: string | null
}) {
  const { plans, profile, subscription: sub, invoices, usage, state, checkoutResult, paymentsEnabled } = props
  const selfServe = plans.filter((p) => !p.contact_sales)
  const hasLiveSub = !!sub?.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(sub.status)
  const currentPlan = plans.find((p) => p.id === (sub?.plan_id ?? profile.plan_id))
  const status = STATUS_LABEL[profile.subscription_status] ?? STATUS_LABEL.incomplete
  const [busy, setBusy] = useState<string | null>(null)
  const [now] = useState(() => Date.now())

  // Size + period used by both the plan picker and the change panel
  const startLoc = hasLiveSub && currentPlan ? (currentPlan.max_branches ?? usage.branches) + (sub?.extra_branches ?? 0) : props.intendedLocations
  const startStaff = hasLiveSub && currentPlan ? (currentPlan.max_staff ?? usage.staff) + (sub?.extra_staff ?? 0) : props.intendedStaff
  const [months, setMonths] = useState<1 | 6 | 12>(((hasLiveSub ? sub?.interval_months : props.intendedMonths) as 1 | 6 | 12) && [1, 6, 12].includes((hasLiveSub ? sub?.interval_months : props.intendedMonths) ?? 0) ? ((hasLiveSub ? sub?.interval_months : props.intendedMonths) as 1 | 6 | 12) : 12)
  const [locations, setLocations] = useState(Math.max(usage.branches, 1, startLoc))
  const [staff, setStaff] = useState(Math.max(usage.staff, 1, startStaff))
  const rec = useMemo(() => recommend(plans, months, locations, staff), [plans, months, locations, staff])

  // change panel
  const [changePlanId, setChangePlanId] = useState(currentPlan?.id ?? selfServe[0]?.id ?? '')
  const [preview, setPreview] = useState<Preview | null>(null)
  const changePlan = plans.find((p) => p.id === changePlanId)
  const changeQuote = changePlan ? quote(changePlan, months, locations, staff, sub?.currency ?? 'usd') : null

  async function post(endpoint: string, body: object | undefined, key: string) {
    setBusy(key)
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
      const json = await res.json()
      if (!res.ok) { toast.error(json.error ?? 'Something went wrong'); setBusy(null); return null }
      return json
    } catch {
      toast.error('Network error — please try again'); setBusy(null); return null
    }
  }
  async function goTo(endpoint: string, body: object | undefined, key: string) {
    const json = await post(endpoint, body, key)
    if (json?.url) window.location.href = json.url
    else setBusy(null)
  }
  async function reviewChange() {
    const json = await post('/api/billing/change', { planId: changePlanId, months, locations, staff, preview: true }, 'preview')
    setBusy(null)
    if (json) setPreview(json)
  }
  async function confirmChange() {
    const json = await post('/api/billing/change', { planId: changePlanId, months, locations, staff }, 'confirm')
    if (json?.ok) { toast.success('Your plan has been updated'); window.location.reload() }
    else setBusy(null)
  }

  const trialDays = rec.kind === 'self_serve' ? rec.quote.plan.trial_days : 7
  const firstChargeDate = props.legacyTrialEnd ? new Date(props.legacyTrialEnd) : new Date(now + trialDays * 86_400_000)
  const offersTrial = props.trialEligible || (!!props.legacyTrialEnd && new Date(props.legacyTrialEnd).getTime() - now > 48 * 3600_000)

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 lg:px-8">
      <h1 className="text-2xl font-bold text-gray-900">Plan & billing</h1>
      <p className="mt-1 text-sm text-gray-500">Your SnipForce subscription, payment method and invoices.</p>

      {checkoutResult === 'success' && (
        <div className="mt-5 flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0" />
          <div><p className="font-semibold">You’re all set.</p><p>A confirmation is on its way to your email. If your plan doesn’t show below yet, refresh in a few seconds.</p></div>
        </div>
      )}
      {checkoutResult === 'cancelled' && <div className="mt-5 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">Checkout was closed — nothing was charged.</div>}
      {state.kind === 'blocked' && state.reason !== 'suspended' && (
        <div className="mt-5 flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            {state.reason === 'incomplete' && (props.trialEligible ? 'Choose a plan and add a card to start your 7-day free trial. You won’t be charged until it ends.' : 'Choose a plan to start using SnipForce.')}
            {state.reason === 'trial_expired' && 'Your free trial has ended. Choose a plan to keep using SnipForce — all your data is safe.'}
            {state.reason === 'canceled' && 'Your subscription has ended. Choose a plan to restore access — all your data is safe.'}
            {state.reason === 'payment_failed' && <>We couldn’t collect your last payment, so your account is paused. {sub?.latest_invoice_url ? <a href={sub.latest_invoice_url} target="_blank" rel="noreferrer" className="font-semibold underline">Pay the open invoice</a> : 'Update your card under Manage billing'} to restore access straight away.</>}
          </div>
        </div>
      )}
      {sub?.status === 'past_due' && (
        <div className="mt-5 flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <div>Your last payment didn’t go through. We’ll retry automatically over the next few days — {sub.latest_invoice_url ? <a href={sub.latest_invoice_url} target="_blank" rel="noreferrer" className="font-semibold underline">pay now</a> : 'update your card under Manage billing'} to avoid interruption.</div>
        </div>
      )}

      {/* Current plan */}
      <section className="mt-6 grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-white p-5 lg:col-span-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-gray-900">{profile.billing_mode === 'manual' ? 'Managed account' : currentPlan && hasLiveSub ? `${currentPlan.name} plan` : 'No plan yet'}</h2>
            <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', status.cls)}>{status.text}</span>
            {sub?.cancel_at_period_end && hasLiveSub && <span className="rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs text-gray-600">Cancelled — ends {sub.current_period_end ? longDate(sub.current_period_end) : 'at period end'}</span>}
          </div>
          <p className="mt-2 text-sm text-gray-500">
            {profile.billing_mode === 'manual' && 'Your account is billed directly by our team. Contact support to make changes.'}
            {profile.billing_mode !== 'manual' && hasLiveSub && sub?.status === 'trialing' && sub.trial_end && (sub.cancel_at_period_end
              ? `Your trial ends on ${longDate(sub.trial_end)} and you won’t be charged. You can undo the cancellation under Manage billing.`
              : `Free trial until ${longDate(sub.trial_end)}. Your first payment of ${formatCents(Math.round((sub.mrr_cents ?? 0) || (currentPlan ? quote(currentPlan, sub.interval_months ?? 1, startLoc, startStaff).totalCents : 0)), sub.currency ?? 'usd')} is taken then. Cancel before that date and you won’t be charged.`)}
            {profile.billing_mode !== 'manual' && hasLiveSub && sub?.status !== 'trialing' && sub?.current_period_end && (sub.cancel_at_period_end
              ? `Your subscription ends on ${longDate(sub.current_period_end)}. You won’t be charged again.`
              : `Renews on ${longDate(sub.current_period_end)}${sub.interval_months ? ` · billed ${INTERVALS.find((i) => i.months === sub.interval_months)?.label.toLowerCase()}` : ''}.`)}
            {profile.billing_mode !== 'manual' && !hasLiveSub && state.kind === 'trial' && `${state.daysLeft} day${state.daysLeft === 1 ? '' : 's'} left in your trial. Choose a plan any time — your first payment is taken when the trial ends.`}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div><dt className="text-xs text-gray-500">Locations</dt><dd className="text-sm font-semibold text-gray-900">{usage.branches} / {profile.max_branches ?? 'Unlimited'}</dd></div>
            <div><dt className="text-xs text-gray-500">Active staff</dt><dd className="text-sm font-semibold text-gray-900">{usage.staff} / {profile.max_staff ?? 'Unlimited'}</dd></div>
            {hasLiveSub && sub?.extra_branches ? <div><dt className="text-xs text-gray-500">Extra locations</dt><dd className="text-sm font-semibold text-gray-900">{sub.extra_branches}</dd></div> : null}
            {hasLiveSub && sub?.extra_staff ? <div><dt className="text-xs text-gray-500">Extra staff</dt><dd className="text-sm font-semibold text-gray-900">{sub.extra_staff}</dd></div> : null}
          </dl>
        </div>
        <div className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900"><CreditCard className="h-4 w-4 text-gray-400" /> Payment & cancellation</h2>
            <p className="mt-2 text-sm text-gray-500">Update your card, billing address or tax ID, download receipts, or cancel — securely through Stripe.</p>
          </div>
          <button disabled={!sub?.stripe_subscription_id || !paymentsEnabled || busy !== null} onClick={() => goTo('/api/billing/portal', undefined, 'portal')} className="mt-4 inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-gray-200 px-4 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50">
            {busy === 'portal' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ExternalLink className="h-4 w-4" />} Manage billing
          </button>
        </div>
      </section>

      {/* Change plan (live subscription) */}
      {hasLiveSub && profile.billing_mode !== 'manual' && !sub?.cancel_at_period_end && (
        <section className="mt-8 rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-gray-900">Change plan, locations or staff</h2>
              <p className="text-sm text-gray-500">You’ll see exactly what changes on your bill before you confirm.</p>
            </div>
            <Period months={months} setMonths={(m) => { setMonths(m); setPreview(null) }} plans={selfServe} />
          </div>
          <div className="mt-5 grid gap-6 md:grid-cols-[1fr_1fr]">
            <div className="space-y-4">
              <label className="block text-sm font-medium text-gray-700">Plan
                <select value={changePlanId} onChange={(e) => { setChangePlanId(e.target.value); setPreview(null) }} className="mt-1.5 h-10 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm">
                  {selfServe.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === currentPlan?.id ? ' (current)' : ''}</option>)}
                </select>
              </label>
              <Stepper label="Locations" value={locations} min={Math.max(1, usage.branches)} onChange={(v) => { setLocations(v); setPreview(null) }} />
              <Stepper label="Staff" value={staff} min={Math.max(1, usage.staff)} onChange={(v) => { setStaff(v); setPreview(null) }} />
              <p className="text-xs text-gray-500">You can’t go below what you use today ({usage.branches} location{usage.branches === 1 ? '' : 's'}, {usage.staff} active staff).</p>
            </div>
            <div className="rounded-xl bg-gray-50 p-4 text-sm">
              {rec.kind === 'contact' ? (
                <p className="text-gray-700">For {locations} locations and {staff} staff we’ll set you up on a custom plan. <Link href={`/support?topic=billing&locations=${locations}&staff=${staff}`} className="font-semibold text-primary hover:underline">Talk to our team</Link>.</p>
              ) : changeQuote && !changeQuote.fits ? (
                <p className="text-gray-700">{changePlan?.name} doesn’t include {changeQuote.reason === 'locations' ? `${locations} locations` : `${staff} staff`}. Try {rec.quote.plan.name}.</p>
              ) : changeQuote && (
                <>
                  <p className="font-semibold text-gray-900">New price: {formatCents(changeQuote.totalCents, sub?.currency ?? 'usd')}{months === 1 ? '/month' : ` every ${months} months`}</p>
                  <ul className="mt-2 space-y-1 text-gray-600">
                    <li>{changeQuote.plan.name} plan · {formatCents(changeQuote.baseCents, sub?.currency ?? 'usd')}</li>
                    {changeQuote.extraBranches > 0 && <li>{changeQuote.extraBranches} extra location{changeQuote.extraBranches === 1 ? '' : 's'} · {formatCents(changeQuote.extraBranches * changeQuote.extraBranchCents, sub?.currency ?? 'usd')}</li>}
                    {changeQuote.extraStaff > 0 && <li>{changeQuote.extraStaff} extra staff · {formatCents(changeQuote.extraStaff * changeQuote.extraStaffCents, sub?.currency ?? 'usd')}</li>}
                  </ul>
                  {preview && !preview.unchanged && (
                    <div className="mt-3 rounded-lg border border-gray-200 bg-white p-3">
                      {preview.trialing
                        ? <p>No charge today. The new price applies when your trial ends{preview.trialEnd ? ` on ${longDate(preview.trialEnd)}` : ''}.</p>
                        : preview.creditNextInvoice
                          ? <p>No charge today. The unused part of your current plan is credited to your next invoice.</p>
                          : <p>Charged today: <strong>{formatCents(preview.dueTodayCents, preview.currency)}</strong> — the prorated difference for the rest of this billing period.</p>}
                    </div>
                  )}
                  {preview?.unchanged && <p className="mt-3 text-gray-600">That’s your current plan — nothing to change.</p>}
                  <div className="mt-4 flex gap-2">
                    {!preview ? (
                      <button onClick={reviewChange} disabled={busy !== null} className="inline-flex h-10 items-center gap-2 rounded-lg bg-gray-900 px-4 font-semibold text-white disabled:opacity-50">{busy === 'preview' && <Loader2 className="h-4 w-4 animate-spin" />}Review change</button>
                    ) : !preview.unchanged && (
                      <>
                        <button onClick={confirmChange} disabled={busy !== null} className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 font-semibold text-white disabled:opacity-50">{busy === 'confirm' && <Loader2 className="h-4 w-4 animate-spin" />}Confirm change</button>
                        <button onClick={() => setPreview(null)} disabled={busy !== null} className="h-10 rounded-lg px-3 text-gray-600 hover:bg-white">Back</button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Plan picker (no subscription yet) */}
      {!hasLiveSub && profile.billing_mode !== 'manual' && (
        <section className="mt-10">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-gray-900">{offersTrial ? 'Start your free trial' : 'Choose your plan'}</h2>
              <p className="text-sm text-gray-500">{offersTrial
                ? `Every plan includes every feature. No charge today. Your first payment is on ${longDate(firstChargeDate)} — cancel any time before then and you won’t be charged.`
                : 'Every plan includes every feature, all updates and secure cloud hosting. Plans differ only by locations, staff and support. No setup fees.'}</p>
            </div>
            <Period months={months} setMonths={setMonths} plans={selfServe} />
          </div>

          <div className="mt-5 grid gap-4 rounded-xl border border-gray-200 bg-white p-4 sm:grid-cols-2">
            <Stepper label="Locations" value={locations} min={Math.max(1, usage.branches)} onChange={setLocations} />
            <Stepper label="Staff who take appointments" value={staff} min={Math.max(1, usage.staff)} onChange={setStaff} />
          </div>

          {!paymentsEnabled && <p className="mt-4 rounded-lg bg-gray-50 p-3 text-sm text-gray-600">Online payments are being switched on. Contact support to subscribe in the meantime.</p>}

          <div className={cn('mt-5 grid gap-4', plans.length >= 3 ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
            {plans.map((plan) => {
              const q = quote(plan, months, locations, staff)
              const isRec = rec.kind === 'self_serve' ? rec.quote.plan.id === plan.id : rec.plan?.id === plan.id
              return (
                <div key={plan.id} className={cn('flex flex-col rounded-xl border bg-white p-5', isRec ? 'border-primary ring-1 ring-primary' : 'border-gray-200')}>
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold text-gray-900">{plan.name}</h3>
                    {isRec && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Best fit</span>}
                  </div>
                  <p className="mt-1 text-sm text-gray-500">{plan.tagline}</p>
                  {plan.contact_sales ? (
                    <>
                      <p className="mt-4 text-2xl font-bold text-gray-900">Custom pricing</p>
                      <p className="text-xs text-gray-500">Built around your locations and team</p>
                    </>
                  ) : q.fits ? (
                    <>
                      <p className="mt-4"><span className="text-3xl font-bold text-gray-900">{formatCents(q.perMonthCents)}</span><span className="text-sm text-gray-500">/mo</span></p>
                      <p className="text-xs text-gray-500">{months === 1 ? 'Billed monthly' : `${formatCents(q.totalCents)} billed every ${months} months`}{q.extraBranches + q.extraStaff > 0 ? ' · incl. extras' : ''}</p>
                    </>
                  ) : (
                    <p className="mt-4 text-sm text-gray-500">Doesn’t fit {q.reason === 'locations' ? `${locations} locations` : q.reason === 'staff' ? `${staff} staff` : 'this size'}.</p>
                  )}
                  <ul className="mt-4 flex-1 space-y-2 text-sm text-gray-700">
                    {plan.features.map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{f}</li>)}
                  </ul>
                  {plan.contact_sales ? (
                    <Link href={`/support?topic=billing&locations=${locations}&staff=${staff}`} className="mt-5 inline-flex h-10 items-center justify-center rounded-lg border border-gray-900 px-4 text-sm font-semibold text-gray-900 hover:bg-gray-50">Talk to sales</Link>
                  ) : (
                    <button
                      disabled={!paymentsEnabled || busy !== null || !q.fits}
                      onClick={() => goTo('/api/billing/checkout', { planId: plan.id, months, locations, staff }, plan.id)}
                      className={cn('mt-5 inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold disabled:opacity-50', isRec ? 'bg-primary text-white hover:bg-primary/90' : 'border border-gray-200 text-gray-900 hover:bg-gray-50')}
                    >
                      {busy === plan.id && <Loader2 className="h-4 w-4 animate-spin" />}
                      {offersTrial ? `Start ${plan.trial_days || 7}-day free trial` : `Subscribe to ${plan.name}`}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <p className="mt-3 text-xs text-gray-500">Prices in USD, excluding taxes. {offersTrial ? 'A card is needed to start the trial; you can cancel any time before it ends.' : 'Cancel any time from Manage billing.'}</p>
        </section>
      )}

      {/* Invoices */}
      <section className="mt-10">
        <h2 className="text-lg font-semibold text-gray-900">Invoices & receipts</h2>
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
                    <td className="px-4 py-2.5 font-medium">{formatCents((inv.status === 'paid' ? inv.amount_paid_cents : inv.amount_due_cents) ?? 0, inv.currency ?? 'usd')}{inv.amount_refunded_cents ? <span className="ml-2 text-xs font-normal text-gray-500">({formatCents(inv.amount_refunded_cents, inv.currency ?? 'usd')} refunded)</span> : null}</td>
                    <td className="px-4 py-2.5 capitalize">{inv.status}</td>
                    <td className="px-4 py-2.5 text-right">{(inv.hosted_invoice_url || inv.invoice_pdf) && <a href={inv.hosted_invoice_url ?? inv.invoice_pdf!} target="_blank" rel="noreferrer" className="text-primary hover:underline">{inv.status === 'open' ? 'Pay' : 'View'}</a>}</td>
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

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Check, Minus, Plus, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { INTERVALS, formatCents, priceFor, recommend, savingsPct, type Plan } from '@/lib/billing/plans'

const signupHref = (planId: string, months: number, locations: number, staff: number) =>
  `/signup?plan=${planId}&months=${months}&locations=${locations}&staff=${staff}`
const salesHref = (locations: number, staff: number) => `/demo?locations=${locations}&staff=${staff}`

function Stepper({ id, label, hint, value, onChange, min = 1, max }: { id: string; label: string; hint: string; value: number; onChange: (v: number) => void; min?: number; max: number }) {
  const set = (v: number) => onChange(Math.min(max, Math.max(min, Math.floor(v) || min)))
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-semibold text-sf-ink">{label}</label>
      <p className="text-[13px] text-sf-muted">{hint}</p>
      <div className="mt-2.5 flex items-center gap-2">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} onClick={() => set(value - 1)} disabled={value <= min} className="flex h-11 w-11 items-center justify-center rounded-xl border border-sf-line bg-white text-sf-ink transition hover:border-sf-ink-2 disabled:opacity-40"><Minus className="h-4 w-4" /></button>
        <input id={id} type="number" inputMode="numeric" min={min} max={max} value={value} onChange={(e) => set(Number(e.target.value))} className="h-11 w-20 rounded-xl border border-sf-line bg-white text-center font-display text-lg font-bold text-sf-ink outline-none focus:border-sf-blue focus:ring-4 focus:ring-sf-blue/15" />
        <button type="button" aria-label={`More ${label.toLowerCase()}`} onClick={() => set(value + 1)} disabled={value >= max} className="flex h-11 w-11 items-center justify-center rounded-xl border border-sf-line bg-white text-sf-ink transition hover:border-sf-ink-2 disabled:opacity-40"><Plus className="h-4 w-4" /></button>
      </div>
      <input aria-hidden tabIndex={-1} type="range" min={min} max={Math.min(max, label === 'Locations' ? 10 : 50)} value={Math.min(value, label === 'Locations' ? 10 : 50)} onChange={(e) => set(Number(e.target.value))} className="mt-3 w-full accent-[#4a41b0]" />
    </div>
  )
}

export default function PricingTable({ plans }: { plans: Plan[] }) {
  const [months, setMonths] = useState<1 | 6 | 12>(12)
  const [locations, setLocations] = useState(1)
  const [staff, setStaff] = useState(5)
  const selfServe = plans.filter((p) => !p.contact_sales)
  const maxSave = Math.max(0, ...selfServe.map((p) => savingsPct(p, 12)))
  const rec = recommend(plans, months, locations, staff)
  const per = months === 1 ? 'Billed monthly' : `Billed every ${months} months`

  return (
    <div>
      <div className="flex justify-center">
        <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-xl border border-sf-line bg-white p-1">
          {INTERVALS.map((i) => {
            const save = selfServe[0] ? savingsPct(selfServe[0], i.months) : 0
            return (
              <button key={i.months} role="radio" aria-checked={months === i.months} onClick={() => setMonths(i.months)} className={cn('rounded-lg px-4 py-2 text-sm font-semibold transition-colors', months === i.months ? 'bg-sf-ink text-white' : 'text-sf-ink-2 hover:text-sf-ink')}>
                {i.label}{save > 0 && <span className={cn('ml-1.5 text-xs font-medium', months === i.months ? 'text-emerald-300' : 'text-sf-green')}>save {save}%</span>}
              </button>
            )
          })}
        </div>
      </div>
      {maxSave > 0 && months === 1 && <p className="mt-3 text-center text-sm text-sf-muted">Save up to {maxSave}% with annual billing.</p>}

      {/* Calculator */}
      <section aria-labelledby="calc-title" className="mx-auto mt-10 grid max-w-5xl overflow-hidden rounded-3xl border border-sf-line bg-white shadow-[0_24px_48px_-32px_rgba(31,29,79,.35)] md:grid-cols-[1fr_1.1fr]">
        <div className="space-y-6 p-7 sm:p-8">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-sf-blue"><Sparkles className="h-3.5 w-3.5" /> Price calculator</p>
            <h2 id="calc-title" className="mt-2 font-display text-2xl font-bold tracking-tight text-sf-ink">What will SnipForce cost you?</h2>
          </div>
          <Stepper id="calc-loc" label="Locations" hint="Salons or branches you run" value={locations} onChange={setLocations} max={100} />
          <Stepper id="calc-staff" label="Staff members" hint="People who take appointments — logins for front desk are free" value={staff} onChange={setStaff} max={500} />
        </div>
        <div className="flex flex-col bg-[#1f1d4f] p-7 text-white sm:p-8" aria-live="polite">
          {rec.kind === 'self_serve' ? (() => {
            const q = rec.quote
            return (
              <>
                <p className="text-sm text-white/70">Recommended for you</p>
                <p className="mt-1 font-display text-3xl font-bold">{q.plan.name}</p>
                <p className="mt-4 flex items-baseline gap-1.5"><span className="font-display text-5xl font-extrabold tracking-tight">{formatCents(q.perMonthCents)}</span><span className="text-white/70">/month</span></p>
                <p className="text-sm text-white/60">{months === 1 ? per : `${formatCents(q.totalCents)} ${per.toLowerCase()}`} · excl. taxes</p>
                <dl className="mt-5 space-y-2 border-t border-white/10 pt-4 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-white/75">{q.plan.name} plan · {q.includedBranches ?? 'unlimited'} location{q.includedBranches === 1 ? '' : 's'}, {q.includedStaff ?? 'unlimited'} staff</dt><dd className="tabular-nums">{formatCents(q.baseCents / months)}/mo</dd></div>
                  {q.extraBranches > 0 && <div className="flex justify-between gap-3"><dt className="text-white/75">{q.extraBranches} extra location{q.extraBranches === 1 ? '' : 's'} × {formatCents(q.extraBranchCents / months)}</dt><dd className="tabular-nums">{formatCents((q.extraBranches * q.extraBranchCents) / months)}/mo</dd></div>}
                  {q.extraStaff > 0 && <div className="flex justify-between gap-3"><dt className="text-white/75">{q.extraStaff} extra staff × {formatCents(q.extraStaffCents / months)}</dt><dd className="tabular-nums">{formatCents((q.extraStaff * q.extraStaffCents) / months)}/mo</dd></div>}
                </dl>
                <ul className="mt-5 space-y-1.5 text-sm text-white/85">
                  {q.plan.features.slice(2, 6).map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#f2a7c9]" />{f}</li>)}
                </ul>
                <div className="mt-auto pt-6">
                  <Link href={signupHref(q.plan.id, months, locations, staff)} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-white font-semibold text-[#1f1d4f] transition hover:bg-[#f2f1fc]">Start 7-day free trial <ArrowRight className="h-4 w-4" /></Link>
                  <p className="mt-2 text-center text-xs text-white/60">No charge for 7 days. Cancel any time before.</p>
                </div>
              </>
            )
          })() : (
            <>
              <p className="text-sm text-white/70">Recommended for you</p>
              <p className="mt-1 font-display text-3xl font-bold">{rec.plan?.name ?? 'A custom plan'}</p>
              <p className="mt-4 font-display text-4xl font-extrabold tracking-tight">Custom pricing</p>
              <p className="mt-2 text-sm leading-6 text-white/75">With {locations} location{locations === 1 ? '' : 's'} and {staff} staff, we’ll put together a plan around your business — usually better value than adding up extras, with hands-on onboarding included.</p>
              {rec.plan && (
                <ul className="mt-5 space-y-1.5 text-sm text-white/85">
                  {rec.plan.features.slice(0, 5).map((f) => <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-[#f2a7c9]" />{f}</li>)}
                </ul>
              )}
              <div className="mt-auto pt-6">
                <Link href={salesHref(locations, staff)} className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-white font-semibold text-[#1f1d4f] transition hover:bg-[#f2f1fc]">Talk to sales <ArrowRight className="h-4 w-4" /></Link>
                <p className="mt-2 text-center text-xs text-white/60">A 30-minute call. We reply within one business day.</p>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Plans */}
      <div className={cn('mt-12 grid gap-5', plans.length >= 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2')}>
        {plans.map((plan) => {
          const p = priceFor(plan, months)
          const monthly = priceFor(plan, 1)
          const eb = priceFor(plan, months, 'usd', 'extra_branch')
          const es = priceFor(plan, months, 'usd', 'extra_staff')
          if (!p && !plan.contact_sales) return null
          const isRec = rec.kind === 'self_serve' ? rec.quote.plan.id === plan.id : rec.plan?.id === plan.id
          return (
            <div key={plan.id} className={cn('relative flex flex-col rounded-2xl border bg-white p-7 transition-shadow', isRec ? 'border-sf-blue shadow-[0_20px_40px_-24px_rgba(26,75,214,.45)]' : 'border-sf-line')}>
              {(isRec || plan.highlight) && <span className={cn('absolute -top-3 left-7 rounded-full px-3 py-1 text-xs font-semibold', isRec ? 'bg-sf-blue text-white' : 'bg-sf-ink text-white')}>{isRec ? 'Best fit for you' : 'Most popular'}</span>}
              <h2 className="font-display text-xl font-bold text-sf-ink">{plan.name}</h2>
              <p className="mt-1 text-[15px] text-sf-muted">{plan.tagline}</p>
              {plan.contact_sales || !p ? (
                <>
                  <p className="mt-6 font-display text-4xl font-extrabold tracking-tight text-sf-ink">Let’s talk</p>
                  <p className="mt-1 h-5 text-sm text-sf-muted">Custom pricing for your group</p>
                  <Link href={salesHref(locations, staff)} className="mt-6 inline-flex h-11 items-center justify-center rounded-lg border border-sf-ink bg-sf-ink text-[15px] font-semibold text-white hover:bg-sf-ink-2">Talk to sales</Link>
                </>
              ) : (
                <>
                  <p className="mt-6 flex items-baseline gap-1">
                    <span className="font-display text-5xl font-extrabold tracking-tight text-sf-ink">{formatCents(p.amount_cents / months)}</span>
                    <span className="text-sf-muted">/month</span>
                  </p>
                  <p className="mt-1 h-5 text-sm text-sf-muted">
                    {months === 1 ? 'Billed monthly' : <>{formatCents(p.amount_cents)} billed every {months} months{monthly && <span className="ml-1 text-sf-muted line-through">{formatCents(monthly.amount_cents * months)}</span>}</>}
                  </p>
                  <Link href={signupHref(plan.id, months, locations, staff)} className={cn('mt-6 inline-flex h-11 items-center justify-center rounded-lg text-[15px] font-semibold', isRec ? 'bg-sf-blue text-white hover:bg-sf-blue-dark' : 'border border-sf-line text-sf-ink hover:border-sf-ink-2')}>Start free trial</Link>
                </>
              )}
              <ul className="mt-7 space-y-3 border-t border-sf-line pt-6">
                {plan.features.map((f) => <li key={f} className="flex gap-2.5 text-[15px] text-sf-ink-2"><Check className="mt-0.5 h-5 w-5 shrink-0 text-sf-green" />{f}</li>)}
              </ul>
              {!plan.contact_sales && (eb && plan.extra_branch_allowed || es && plan.extra_staff_allowed) && (
                <div className="mt-5 rounded-xl bg-sf-soft px-4 py-3 text-sm text-sf-ink-2">
                  <p className="font-semibold text-sf-ink">Grow as you go</p>
                  {plan.extra_branch_allowed && eb && <p>+{formatCents(eb.amount_cents / months)}/month per extra location</p>}
                  {plan.extra_staff_allowed && es && <p>+{formatCents(es.amount_cents / months)}/month per extra staff member</p>}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <p className="mt-6 text-center text-sm text-sf-muted">Prices in USD, excluding taxes. Unlimited front-desk and manager logins on every plan. <Link href="/contact" className="font-semibold text-sf-blue hover:underline">Questions? Talk to us</Link>.</p>
    </div>
  )
}

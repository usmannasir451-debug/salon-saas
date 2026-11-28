'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { INTERVALS, formatCents, priceFor, savingsPct, type Plan } from '@/lib/billing/plans'

export default function PricingTable({ plans }: { plans: Plan[] }) {
  const [months, setMonths] = useState<1 | 6 | 12>(12)
  const maxSave = Math.max(0, ...plans.map((p) => savingsPct(p, 12)))

  return (
    <div>
      <div className="flex justify-center">
        <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-xl border border-sf-line bg-white p-1">
          {INTERVALS.map((i) => {
            const save = plans[0] ? savingsPct(plans[0], i.months) : 0
            return (
              <button key={i.months} role="radio" aria-checked={months === i.months} onClick={() => setMonths(i.months)} className={cn('rounded-lg px-4 py-2 text-sm font-semibold transition-colors', months === i.months ? 'bg-sf-ink text-white' : 'text-sf-ink-2 hover:text-sf-ink')}>
                {i.label}{save > 0 && <span className={cn('ml-1.5 text-xs font-medium', months === i.months ? 'text-emerald-300' : 'text-sf-green')}>save {save}%</span>}
              </button>
            )
          })}
        </div>
      </div>
      {maxSave > 0 && months === 1 && <p className="mt-3 text-center text-sm text-sf-muted">Save up to {maxSave}% with annual billing.</p>}

      <div className="mt-10 grid gap-5 lg:grid-cols-3">
        {plans.map((plan) => {
          const p = priceFor(plan, months)
          const monthly = priceFor(plan, 1)
          const extra = priceFor(plan, months, 'usd', 'extra_branch')
          if (!p) return null
          const perMonth = p.amount_cents / months
          return (
            <div key={plan.id} className={cn('relative flex flex-col rounded-2xl border bg-white p-7', plan.highlight ? 'border-sf-blue shadow-[0_20px_40px_-24px_rgba(26,75,214,.45)]' : 'border-sf-line')}>
              {plan.highlight && <span className="absolute -top-3 left-7 rounded-full bg-sf-blue px-3 py-1 text-xs font-semibold text-white">Most popular</span>}
              <h2 className="font-display text-xl font-bold text-sf-ink">{plan.name}</h2>
              <p className="mt-1 text-[15px] text-sf-muted">{plan.tagline}</p>
              <p className="mt-6 flex items-baseline gap-1">
                <span className="font-display text-5xl font-extrabold tracking-tight text-sf-ink">{formatCents(perMonth)}</span>
                <span className="text-sf-muted">/month</span>
              </p>
              <p className="mt-1 h-5 text-sm text-sf-muted">
                {months === 1 ? 'Billed monthly' : <>{formatCents(p.amount_cents)} billed every {months} months{monthly && <span className="ml-1 text-sf-muted line-through">{formatCents(monthly.amount_cents)}</span>}</>}
              </p>
              <Link href={`/signup?plan=${plan.id}&months=${months}`} className={cn('mt-6 inline-flex h-11 items-center justify-center rounded-lg text-[15px] font-semibold', plan.highlight ? 'bg-sf-blue text-white hover:bg-sf-blue-dark' : 'border border-sf-line text-sf-ink hover:border-sf-ink-2')}>Start free trial</Link>
              <ul className="mt-7 space-y-3 border-t border-sf-line pt-6">
                {plan.features.map((f) => <li key={f} className="flex gap-2.5 text-[15px] text-sf-ink-2"><Check className="mt-0.5 h-5 w-5 shrink-0 text-sf-green" />{f}</li>)}
              </ul>
              {plan.extra_branch_allowed && extra && <p className="mt-5 text-sm text-sf-muted">Additional locations {formatCents(extra.amount_cents / months)}/month each.</p>}
            </div>
          )
        })}
      </div>
      <p className="mt-6 text-center text-sm text-sf-muted">Prices in USD. Taxes may apply. Need more than {Math.max(...plans.map((p) => p.max_staff ?? 0))} staff or a custom setup? <Link href="/contact" className="font-semibold text-sf-blue hover:underline">Talk to us</Link>.</p>
    </div>
  )
}

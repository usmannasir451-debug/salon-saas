'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'
import { INTERVALS, formatCents, priceFor, savingsPct, type Plan } from '@/lib/billing/plans'

const signupHref = (planId: string, months: number) => `/signup?plan=${planId}&months=${months}`

/** What every plan includes. Plans differ only by size and support. */
const EVERY_PLAN: { title: string; items: string[] }[] = [
  { title: 'Bookings', items: ['Calendar and appointments', 'Online booking page', 'Walk-ins and waitlist', 'Reminders and reviews'] },
  { title: 'Checkout', items: ['Point of sale and receipts', 'Split payments and held orders', 'Gift cards and client wallet', 'Shifts, cash drawer and tips'] },
  { title: 'Clients', items: ['Client profiles and history', 'Memberships and packages', 'Loyalty points', 'Instant lookup by phone'] },
  { title: 'Running the business', items: ['Sales, insights and profit & loss', 'Inventory and expenses', 'Payroll and attendance', 'Staff performance'] },
  { title: 'Team and locations', items: ['Roles and permissions', 'Access limited by location', 'Front-desk and manager logins', 'Customisable dashboard'] },
]

export default function PricingTable({ plans }: { plans: Plan[] }) {
  const [months, setMonths] = useState<1 | 6 | 12>(12)
  const selfServe = plans.filter((p) => !p.contact_sales)
  const maxSave = Math.max(0, ...selfServe.map((p) => savingsPct(p, 12)))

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

      {/* Plans */}
      <div className={cn('mt-10 grid gap-5', plans.length >= 3 ? 'lg:grid-cols-3' : 'lg:grid-cols-2')}>
        {plans.map((plan) => {
          const p = priceFor(plan, months)
          const monthly = priceFor(plan, 1)
          const eb = priceFor(plan, months, 'usd', 'extra_branch')
          const es = priceFor(plan, months, 'usd', 'extra_staff')
          if (!p && !plan.contact_sales) return null
          const grow = !plan.contact_sales && ((plan.extra_branch_allowed && eb) || (plan.extra_staff_allowed && es))
          return (
            <div key={plan.id} className={cn('relative flex flex-col rounded-2xl border bg-white p-7', plan.highlight ? 'border-sf-blue shadow-[0_20px_40px_-24px_rgba(26,75,214,.45)]' : 'border-sf-line')}>
              {plan.highlight && <span className="absolute -top-3 left-7 rounded-full bg-sf-blue px-3 py-1 text-xs font-semibold text-white">Most popular</span>}
              <h2 className="font-display text-xl font-bold text-sf-ink">{plan.name}</h2>
              <p className="mt-1 text-[15px] text-sf-muted">{plan.tagline}</p>
              {plan.contact_sales || !p ? (
                <>
                  <p className="mt-6 font-display text-4xl font-extrabold tracking-tight text-sf-ink">Let’s talk</p>
                  <p className="mt-1 h-5 text-sm text-sf-muted">Custom pricing for your group</p>
                  <Link href="/demo" className="mt-6 inline-flex h-11 items-center justify-center rounded-lg border border-sf-ink bg-sf-ink text-[15px] font-semibold text-white hover:bg-sf-ink-2">Talk to sales</Link>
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
                  <Link href={signupHref(plan.id, months)} className={cn('mt-6 inline-flex h-11 items-center justify-center rounded-lg text-[15px] font-semibold', plan.highlight ? 'bg-sf-blue text-white hover:bg-sf-blue-dark' : 'border border-sf-line text-sf-ink hover:border-sf-ink-2')}>Start free trial</Link>
                </>
              )}
              <ul className="mt-7 space-y-3 border-t border-sf-line pt-6">
                {plan.features.map((f) => <li key={f} className="flex gap-2.5 text-[15px] text-sf-ink-2"><Check className="mt-0.5 h-5 w-5 shrink-0 text-sf-green" />{f}</li>)}
              </ul>
              {grow && (
                <div className="mt-auto pt-5">
                  <div className="rounded-xl bg-sf-soft px-4 py-3 text-sm text-sf-ink-2">
                    <p className="font-semibold text-sf-ink">Grow as you go</p>
                    {plan.extra_branch_allowed && eb && <p>+{formatCents(eb.amount_cents / months)}/month per extra location</p>}
                    {plan.extra_staff_allowed && es && <p>+{formatCents(es.amount_cents / months)}/month per extra staff member</p>}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <p className="mt-6 text-center text-sm text-sf-muted">Prices in USD, excluding taxes. Unlimited front-desk and manager logins on every plan. <Link href="/contact" className="font-semibold text-sf-blue hover:underline">Questions? Talk to us</Link>.</p>

      {/* Included on every plan */}
      <section aria-labelledby="every-plan" className="mt-16 rounded-3xl border border-sf-line bg-white p-7 sm:p-10">
        <h2 id="every-plan" className="font-display text-2xl font-bold tracking-tight text-sf-ink sm:text-3xl">Included on every plan</h2>
        <p className="mt-2 max-w-2xl text-[15px] leading-7 text-sf-muted">No feature is held back for a bigger plan. A one-chair studio gets the same product as a group with ten locations; you only pay more as you add locations and staff.</p>
        <div className="mt-8 grid gap-8 sm:grid-cols-2 lg:grid-cols-5">
          {EVERY_PLAN.map((g) => (
            <div key={g.title}>
              <h3 className="font-semibold text-sf-ink">{g.title}</h3>
              <ul className="mt-3 space-y-2">
                {g.items.map((i) => <li key={i} className="flex gap-2 text-sm leading-6 text-sf-ink-2"><Check className="mt-1 h-4 w-4 shrink-0 text-sf-green" />{i}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

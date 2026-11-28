import type { Metadata } from 'next'
import { getPublicPlans } from '@/lib/billing/plans'
import { CtaBand } from '@/components/marketing/Blocks'
import PricingTable from './PricingTable'

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Simple SnipForce pricing for salons and spas. Monthly, six-month and annual plans with a 14-day free trial and no contract.',
  alternates: { canonical: '/pricing' },
}

export const revalidate = 300 // plans are edited in /admin; refresh every 5 minutes

const FAQ = [
  ['What counts as a staff member?', 'Active team members you schedule or pay in SnipForce. Inactive staff don’t count, so seasonal team members are free when they’re not working.'],
  ['Can I change plans later?', 'Yes. Upgrade or downgrade from your billing page at any time. Stripe prorates the difference automatically.'],
  ['Is there a setup fee?', 'No. The guided setup is free, and there are no hidden fees.'],
  ['Which payment methods do you accept?', 'All major credit and debit cards, processed securely by Stripe.'],
  ['Do you offer discounts for longer terms?', 'Yes — pay every six months or annually and save compared with monthly billing. The saving is shown on each plan.'],
]

export default async function PricingPage() {
  const plans = await getPublicPlans()
  return (
    <>
      <section className="border-b border-sf-line bg-gradient-to-b from-sf-soft to-white">
        <div className="sf-container py-16 text-center sm:py-20">
          <p className="sf-eyebrow">Pricing</p>
          <h1 className="mx-auto mt-3 max-w-3xl font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">Straightforward pricing. Everything included.</h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg leading-8 text-sf-muted">Pick the plan that fits your team size. Every plan includes appointments, calendar, walk-ins, point of sale, clients and loyalty. Try it free for 14 days — no card required.</p>
        </div>
      </section>
      <section className="sf-container py-14">
        {plans.length === 0 ? (
          <p className="rounded-xl border border-sf-line p-8 text-center text-sf-muted">Pricing is loading. Please refresh, or <a className="text-sf-blue underline" href="/contact">contact us</a>.</p>
        ) : (
          <PricingTable plans={plans} />
        )}
      </section>
      <section className="border-t border-sf-line bg-sf-soft">
        <div className="sf-container grid gap-10 py-16 lg:grid-cols-[1fr_1.6fr]">
          <h2 className="font-display text-3xl font-bold tracking-tight text-sf-ink">Pricing questions</h2>
          <dl className="divide-y divide-sf-line rounded-xl border border-sf-line bg-white">
            {FAQ.map(([q, a]) => (
              <details key={q} className="group px-6 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-sf-ink">{q}<span className="text-sf-muted group-open:rotate-45" aria-hidden>+</span></summary>
                <p className="mt-3 text-[15px] leading-7 text-sf-muted">{a}</p>
              </details>
            ))}
          </dl>
        </div>
      </section>
      <CtaBand title="Not sure which plan fits?" body="Start on any plan during your free trial and switch before you’re charged — or talk it through with us." />
    </>
  )
}

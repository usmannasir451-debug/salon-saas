import type { Metadata } from 'next'
import { getPublicPlans } from '@/lib/billing/plans'
import { CtaBand } from '@/components/marketing/Blocks'
import PricingTable from './PricingTable'

export const metadata: Metadata = {
  title: 'Pricing',
  description: 'Every SnipForce feature on every plan. You pay for the size of your salon or spa: locations and staff. 7-day free trial, no contract.',
  alternates: { canonical: '/pricing' },
}

export const revalidate = 300 // plans are edited in /admin; refresh every 5 minutes

const FAQ = [
  ['How does the free trial work?', 'Pick a plan and add a card. You get the full product for 7 days and pay nothing. We email you before the trial ends; your plan then starts automatically. Cancel any time before the trial ends in Plan & billing and you won’t be charged.'],
  ['What counts as a staff member?', 'Active team members who take appointments. Inactive staff don’t count, so seasonal team members are free when they’re not working. Logins for your front desk, cashiers and managers are unlimited and free.'],
  ['Do smaller plans get fewer features?', 'No. Every plan includes every feature: reports, payroll, inventory, memberships, gift cards, the client wallet, shifts and everything else. Plans differ only by the locations and staff included, and the level of support.'],
  ['What if my salon has more staff than my plan includes?', 'Add staff one at a time for a small monthly amount — you never have to move to a bigger plan just because you hired one more person. Staff are shared across all your locations.'],
  ['Can I add locations later?', 'Yes. Add a location from Plan & billing whenever you open one. You pay a prorated amount for the rest of your billing period, then the regular price.'],
  ['Can I change plans later?', 'Yes, from Plan & billing. Upgrades take effect straight away and you’re charged only the prorated difference; downgrades leave a credit on your next invoice. You’ll see the exact amount before you confirm.'],
  ['What happens if a payment fails?', 'Your account stays open while we automatically retry over the next few days, and we email you a secure link to update your card. If payment still doesn’t go through, your data is kept safe until you’re back.'],
  ['Is there a contract or setup fee?', 'No contract and no setup fee. Pay monthly, every six months or annually — longer terms are discounted.'],
  ['Which payment methods do you accept?', 'All major credit and debit cards, processed securely by Stripe. Taxes such as VAT or GST are added where they apply.'],
]

export default async function PricingPage() {
  const plans = await getPublicPlans()
  return (
    <>
      <section className="border-b border-sf-line bg-gradient-to-b from-sf-soft to-white">
        <div className="sf-container py-16 text-center sm:py-20">
          <p className="sf-eyebrow">Pricing</p>
          <h1 className="mx-auto mt-3 max-w-3xl font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">Every feature, every plan. Pay for your size.</h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg leading-8 text-sf-muted">Nothing is locked behind a bigger plan. Plans differ only by how many locations and staff they include, and how much help you get from us. Try it free for 7 days — you won’t be charged until your trial ends.</p>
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
      <CtaBand title="Not sure which plan fits?" body="Pick the one closest to your size today. You get every feature either way, and you can change plan from Plan & billing at any time." />
    </>
  )
}

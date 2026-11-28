import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { FEATURES } from '@/lib/marketing/content'
import { ProductPreview } from '@/components/marketing/ProductPreview'
import { CtaBand, PageHero, PrimaryCta, SecondaryCta } from '@/components/marketing/Blocks'

export const metadata: Metadata = {
  title: 'Product overview',
  description: 'How SnipForce connects your calendar, checkout, clients, team and reporting in one salon and spa management system.',
  alternates: { canonical: '/product' },
}

const FLOW = [
  ['Book', 'A client calls or walks in. Phone lookup recognises them instantly.'],
  ['Serve', 'The calendar shows who is with whom, by staff and by location.'],
  ['Check out', 'One click opens checkout with services and staff pre-filled.'],
  ['Reward', 'Loyalty points, memberships and packages update automatically.'],
  ['Pay the team', 'Revenue flows into commission, payroll and performance.'],
  ['Review', 'Dashboard and P&L show how the day, week and month went.'],
]

export default function ProductPage() {
  const groups = ['Front desk', 'Clients', 'Team & business'] as const
  return (
    <>
      <PageHero eyebrow="Product overview" title="One connected system, from first booking to month-end" intro="SnipForce replaces the appointment book, the till spreadsheet, the loyalty cards and the payroll calculator — and keeps them all in sync.">
        <div className="mt-8 flex flex-wrap gap-3"><PrimaryCta /><SecondaryCta /></div>
      </PageHero>

      <section className="sf-container py-20">
        <h2 className="font-display text-3xl font-bold tracking-tight text-sf-ink">How a visit flows through SnipForce</h2>
        <ol className="mt-10 grid gap-px overflow-hidden rounded-xl border border-sf-line bg-sf-line sm:grid-cols-2 lg:grid-cols-3">
          {FLOW.map(([t, b], i) => (
            <li key={t} className="bg-white p-6">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-sf-blue-tint font-display text-sm font-bold text-sf-blue">{i + 1}</span>
              <p className="mt-4 font-display text-lg font-bold text-sf-ink">{t}</p>
              <p className="mt-1 text-[15px] leading-6 text-sf-muted">{b}</p>
            </li>
          ))}
        </ol>
      </section>

      {groups.map((g, gi) => (
        <section key={g} className={gi % 2 === 0 ? 'border-t border-sf-line bg-sf-soft' : 'border-t border-sf-line'}>
          <div className="sf-container py-20">
            <p className="sf-eyebrow">{g}</p>
            <div className="mt-8 grid gap-6 lg:grid-cols-2">
              {FEATURES.filter((f) => f.group === g).map((f) => (
                <Link key={f.slug} href={`/features/${f.slug}`} className="group flex flex-col rounded-xl border border-sf-line bg-white p-6 hover:border-sf-blue">
                  <h3 className="font-display text-xl font-bold text-sf-ink">{f.nav}</h3>
                  <p className="mt-2 flex-1 text-[15px] leading-7 text-sf-muted">{f.intro}</p>
                  <span className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-sf-blue">Explore {f.nav.toLowerCase()} <ArrowRight className="h-4 w-4" /></span>
                </Link>
              ))}
            </div>
          </div>
        </section>
      ))}

      <section className="sf-container grid items-center gap-12 border-t border-sf-line py-20 lg:grid-cols-2">
        <div>
          <h2 className="font-display text-3xl font-bold tracking-tight text-sf-ink">Secure by design</h2>
          <p className="mt-4 text-lg leading-8 text-sf-muted">Each business’s data is isolated at the database level, team members only see what their role allows, and your subscription is billed securely through Stripe. Export your data whenever you like.</p>
        </div>
        <ProductPreview kind="staff" />
      </section>
      <CtaBand />
    </>
  )
}

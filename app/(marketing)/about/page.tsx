import type { Metadata } from 'next'
import { CtaBand, PageHero } from '@/components/marketing/Blocks'

export const metadata: Metadata = {
  title: 'About SnipForce',
  description: 'SnipForce is salon and spa management software built by Mettle Technologies for appointment-based beauty and wellness businesses.',
  alternates: { canonical: '/about' },
}

const PRINCIPLES = [
  ['Calm by default', 'A reception desk is busy enough. Every screen shows what matters now, and keeps the rest one click away.'],
  ['Fewer steps, every time', 'We measure work in clicks. Check-in to payment should never mean re-typing what the system already knows.'],
  ['Honest numbers', 'Prices are frozen at the time of sale, discounts and loyalty are shown separately, and reports always reconcile.'],
  ['Built for every market', 'Currency, tax, time zone and date formats are settings — not assumptions baked into code.'],
  ['Your data is yours', 'Each business is isolated at the database level, and you can export your records whenever you want.'],
  ['Simple, fair pricing', 'Transparent plans with no setup fees, no contracts and real discounts for longer terms.'],
]

export default function AboutPage() {
  return (
    <>
      <PageHero eyebrow="About SnipForce" title="Software that respects how service businesses actually work" intro="SnipForce is built for the people behind the front desk — owners, managers, receptionists and stylists — who need software that is quick to learn, fast to use and dependable on the busiest day of the week." />
      <section className="sf-container grid gap-12 py-20 lg:grid-cols-[1fr_1.4fr]">
        <div>
          <h2 className="font-display text-3xl font-bold tracking-tight text-sf-ink">Why we built it</h2>
        </div>
        <div className="space-y-5 text-lg leading-8 text-sf-muted">
          <p>Most salons and spas run on a patchwork: a booking app, a till, a spreadsheet for commission, paper loyalty cards and a separate tool for expenses. Every hand-off is a chance for something to be missed.</p>
          <p>SnipForce puts all of it in one place. A booking becomes a sale, a sale becomes loyalty points and commission, and everything shows up in the same reports — for one location or many.</p>
        </div>
      </section>
      <section className="border-t border-sf-line bg-sf-soft">
        <div className="sf-container py-20">
          <h2 className="font-display text-3xl font-bold tracking-tight text-sf-ink">What we believe</h2>
          <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {PRINCIPLES.map(([t, b]) => (
              <div key={t} className="rounded-xl border border-sf-line bg-white p-6">
                <h3 className="font-display text-lg font-bold text-sf-ink">{t}</h3>
                <p className="mt-2 text-[15px] leading-7 text-sf-muted">{b}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="sf-container grid gap-10 py-20 lg:grid-cols-[1fr_1.4fr]">
        <h2 className="font-display text-3xl font-bold tracking-tight text-sf-ink">A product by Mettle Technologies</h2>
        <div className="space-y-5 text-lg leading-8 text-sf-muted">
          <p>SnipForce is designed, built and supported by <a href="https://mettletechnologies.com" target="_blank" rel="noreferrer" className="font-semibold text-sf-ink hover:text-sf-blue">Mettle Technologies</a>, a technology company focused on intelligent software for businesses.</p>
          <p>Questions, feedback or partnership ideas? Write to <a href="mailto:hello@mettletechnologies.com" className="font-semibold text-sf-blue hover:underline">hello@mettletechnologies.com</a>.</p>
        </div>
      </section>
      <CtaBand />
    </>
  )
}

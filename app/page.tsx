import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CalendarRange, CreditCard, Users, BarChart3, Store, Crown, ShieldCheck, Globe2, Smartphone } from 'lucide-react'
import { ProductPreview } from '@/components/marketing/ProductPreview'
import { CheckList, CtaBand, PrimaryCta, SecondaryCta, SectionHeading } from '@/components/marketing/Blocks'
import { FAQ, FEATURES, INDUSTRIES } from '@/lib/marketing/content'
import { MarketingShell } from '@/components/marketing/MarketingShell'

export const metadata: Metadata = {
  title: { absolute: 'SnipForce — Salon & Spa Software for Appointments, POS and Staff' },
  alternates: { canonical: '/' },
}

const PILLARS = [
  { icon: CalendarRange, title: 'Online booking & calendar', body: 'Clients book 24/7 from your own page; your team sees everything in day, week and staff views.', href: '/features/online-booking' },
  { icon: CreditCard, title: 'Point of sale & walk-ins', body: 'Fast checkout with discounts, loyalty, memberships and any payment method.', href: '/features/pos' },
  { icon: Users, title: 'Team, pay & permissions', body: 'Six roles, commission payroll, attendance and per-location access.', href: '/features/staff' },
  { icon: BarChart3, title: 'Reports that explain themselves', body: 'Period-over-period dashboard and a built-in profit & loss.', href: '/features/reporting' },
]

export default function HomePage() {
  return (
    <MarketingShell>
      {/* Hero */}
      <section className="relative overflow-hidden border-b border-sf-line">
        <div className="absolute inset-0 bg-[radial-gradient(900px_500px_at_85%_10%,#e2d4f6_0%,transparent_60%),radial-gradient(700px_420px_at_60%_90%,#f7cfe0_0%,transparent_60%),radial-gradient(600px_400px_at_100%_70%,#cfdaf7_0%,transparent_60%)] opacity-90" aria-hidden />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgb(31_29_79/0.05)_1px,transparent_0)] [background-size:24px_24px] [mask-image:linear-gradient(to_bottom,black,transparent)]" aria-hidden />
        <div className="sf-container relative grid items-center gap-12 py-16 lg:grid-cols-[1fr_1.15fr] lg:py-24">
          <div>
            <p className="sf-eyebrow">Salon & spa management software</p>
            <h1 className="mt-4 font-display text-[2.6rem] font-extrabold leading-[1.06] tracking-tight text-sf-ink sm:text-6xl">
              Run your front desk, team and numbers <span className="bg-gradient-to-r from-[#b4246e] via-[#6a5fc9] to-[#3c3591] bg-clip-text text-transparent">in one place.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-8 text-sf-muted">
              SnipForce brings online booking, appointments, walk-ins, checkout, clients, staff and reporting together — so your team spends less time on screens and more time with clients.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <PrimaryCta>Start free trial</PrimaryCta>
              <SecondaryCta>Book a demo</SecondaryCta>
            </div>
            <p className="mt-4 text-sm text-sf-muted">7-day free trial · No charge until it ends · Cancel anytime</p>
          </div>
          <div className="relative">
            <div aria-hidden className="absolute -inset-6 rounded-[2rem] bg-white/40 blur-2xl" />
            <div className="relative"><ProductPreview kind="calendar" /></div>
          </div>
        </div>
      </section>

      {/* Facts strip (true statements only) */}
      <section className="border-b border-sf-line bg-white">
        <div className="sf-container grid grid-cols-2 gap-6 py-8 text-sm md:grid-cols-4">
          {[
            [Store, 'One location or many', 'Branch-level access and reporting'],
            [Globe2, 'Any country, any currency', 'Local tax, time zone and formats'],
            [Smartphone, 'Desktop, tablet and phone', 'Nothing to install'],
            [ShieldCheck, 'Your data stays yours', 'Export to CSV anytime'],
          ].map(([Icon, t, s]) => {
            const I = Icon as typeof Store
            return (
              <div key={t as string} className="flex gap-3">
                <I className="mt-0.5 h-5 w-5 shrink-0 text-sf-blue" />
                <div><p className="font-semibold text-sf-ink">{t as string}</p><p className="text-sf-muted">{s as string}</p></div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Pillars */}
      <section className="sf-container py-20 sm:py-24">
        <SectionHeading eyebrow="One system" title="Everything a service business runs on, connected" intro="Every booking, sale and client visit updates the same records, so your calendar, checkout, payroll and reports always agree." />
        <div className="mt-12 grid gap-px overflow-hidden rounded-xl border border-sf-line bg-sf-line sm:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <Link key={p.title} href={p.href} className="group bg-white p-6 transition-colors hover:bg-sf-soft">
              <p.icon className="h-6 w-6 text-sf-blue" />
              <h3 className="mt-4 font-display text-lg font-bold text-sf-ink">{p.title}</h3>
              <p className="mt-2 text-[15px] leading-6 text-sf-muted">{p.body}</p>
              <span className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-sf-blue">Learn more <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" /></span>
            </Link>
          ))}
        </div>
      </section>

      {/* Feature rows */}
      {[
        { f: 'appointments', eyebrow: 'Appointments', title: 'Know every client before they say their name', body: 'Type a phone number and SnipForce shows the client’s name, visit history, loyalty points and membership — right inside the booking form. When they arrive, “Check in / Bill” opens checkout with everything already filled in.', points: ['Instant phone lookup while you type', 'One-click check-in to checkout', 'Clear statuses from booked to completed'] },
        { f: 'pos', eyebrow: 'Point of sale', title: 'Checkout built for a busy reception desk', body: 'Services on the left, the order on the right. Add items with a tap, adjust quantities, redeem a membership or loyalty points, and take payment with the methods you accept.', points: ['Memberships and packages applied at checkout', 'Discounts by amount or percentage', 'Branded PDF receipts with tax'] },
        { f: 'memberships', eyebrow: 'Memberships & packages', title: 'Turn regulars into recurring revenue', body: 'Create service-based or prepaid-balance memberships and session packages with expiry dates. SnipForce tracks what’s left and deducts it at checkout.', points: ['Monthly, quarterly or yearly plans', 'Session packages with expiry', 'Membership revenue in your reports'] },
        { f: 'reports', eyebrow: 'Reporting', title: 'Numbers you can act on', body: 'Every dashboard figure is compared with the previous period. See sales by source and payment method, staff performance, busy hours, and a full profit & loss by location.', points: ['Period-over-period comparison', 'P&L with expenses and discounts', 'Staff revenue and commission'] },
      ].map((row, i) => (
        <section key={row.f} className={i % 2 ? 'bg-sf-soft' : 'bg-white'}>
          <div className="sf-container grid items-center gap-12 py-20 lg:grid-cols-2">
            <div className={i % 2 ? 'lg:order-2' : ''}>
              <p className="sf-eyebrow">{row.eyebrow}</p>
              <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-sf-ink sm:text-4xl">{row.title}</h2>
              <p className="mt-4 text-lg leading-8 text-sf-muted">{row.body}</p>
              <CheckList items={row.points} className="mt-6" />
              <Link href={`/features/${row.f === 'reports' ? 'reporting' : row.f}`} className="mt-7 inline-flex items-center gap-1 font-semibold text-sf-blue hover:underline">Explore {row.eyebrow.toLowerCase()} <ArrowRight className="h-4 w-4" /></Link>
            </div>
            <ProductPreview kind={row.f as 'pos'} />
          </div>
        </section>
      ))}

      {/* Multi-location */}
      <section className="sf-container py-20 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr] lg:items-center">
          <div>
            <SectionHeading eyebrow="Growing businesses" title="From one chair to many locations" intro="Add locations as you grow. Owners see everything; managers and front desk see only their branch. Payroll, attendance and expenses are tracked per location." />
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {[['Six roles', 'Owner, regional manager, manager, receptionist, cashier and staff.'], ['Your brand', 'Your logo and colour across the app your team uses.'], ['Regional settings', 'Currency, tax, time zone and date format per business.'], ['Clean handover', 'Check-in, checkout and payroll all linked to the right person.']].map(([t, b]) => (
                <div key={t} className="rounded-lg border border-sf-line p-4"><p className="font-semibold text-sf-ink">{t}</p><p className="mt-1 text-sm text-sf-muted">{b}</p></div>
              ))}
            </div>
          </div>
          <ProductPreview kind="locations" />
        </div>
      </section>

      {/* Industries */}
      <section className="border-y border-sf-line bg-sf-soft">
        <div className="sf-container py-20">
          <SectionHeading eyebrow="Who it’s for" title="Made for appointment-based beauty and wellness businesses" />
          <div className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {INDUSTRIES.map((ind) => (
              <Link key={ind.slug} href={`/industries/${ind.slug}`} className="group flex items-center justify-between rounded-lg border border-sf-line bg-white px-5 py-4 hover:border-sf-blue">
                <span><span className="block font-semibold text-sf-ink">{ind.name}</span><span className="text-sm text-sf-muted">{ind.short}</span></span>
                <ArrowRight className="h-4 w-4 text-sf-muted group-hover:text-sf-blue" />
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Setup */}
      <section className="sf-container py-20 sm:py-24">
        <SectionHeading center eyebrow="Getting started" title="Set up on your own, in one sitting" intro="No onboarding call required. A guided setup gets your business ready, and everything can be changed later." />
        <ol className="mt-12 grid gap-6 md:grid-cols-4">
          {[['Create your account', 'Pick your country — currency, time zone and date format are set for you.'], ['Add your locations', 'One or several, each with its own address and phone.'], ['Choose your services', 'Start from a suggested menu for your business type and adjust prices.'], ['Add your team', 'Add staff now; give them their own logins whenever you’re ready.']].map(([t, b], i) => (
            <li key={t} className="relative rounded-xl border border-sf-line p-6">
              <span className="font-display text-sm font-bold text-sf-blue">Step {i + 1}</span>
              <p className="mt-2 font-display text-lg font-bold text-sf-ink">{t}</p>
              <p className="mt-2 text-[15px] leading-6 text-sf-muted">{b}</p>
            </li>
          ))}
        </ol>
        <div className="mt-10 flex justify-center gap-3"><PrimaryCta>Start free trial</PrimaryCta><SecondaryCta href="/pricing">See pricing</SecondaryCta></div>
      </section>

      {/* Product index */}
      <section className="border-t border-sf-line">
        <div className="sf-container py-20">
          <SectionHeading eyebrow="All features" title="Explore the product" />
          <div className="mt-10 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <Link key={f.slug} href={`/features/${f.slug}`} className="group">
                <p className="font-semibold text-sf-ink group-hover:text-sf-blue">{f.nav} <span aria-hidden>→</span></p>
                <p className="mt-1 text-[15px] text-sf-muted">{f.navBlurb}</p>
              </Link>
            ))}
            <Link href="/features/memberships" className="group">
              <p className="inline-flex items-center gap-1.5 font-semibold text-sf-ink group-hover:text-sf-blue"><Crown className="h-4 w-4 text-amber-500" /> Loyalty programme <span aria-hidden>→</span></p>
              <p className="mt-1 text-[15px] text-sf-muted">Points on every visit, redeemable at checkout</p>
            </Link>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section className="border-t border-sf-line bg-sf-soft">
        <div className="sf-container grid gap-10 py-20 lg:grid-cols-[1fr_1.6fr]">
          <SectionHeading eyebrow="FAQ" title="Questions, answered" intro="Can’t find what you’re looking for? Email hello@snip-force.com." />
          <dl className="divide-y divide-sf-line rounded-xl border border-sf-line bg-white">
            {FAQ.map((f) => (
              <details key={f.q} className="group px-6 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-sf-ink">{f.q}<span className="text-sf-muted transition-transform group-open:rotate-45" aria-hidden>+</span></summary>
                <p className="mt-3 text-[15px] leading-7 text-sf-muted">{f.a}</p>
              </details>
            ))}
          </dl>
        </div>
      </section>

      <CtaBand />

      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'SnipForce', applicationCategory: 'BusinessApplication', operatingSystem: 'Web',
        description: 'Salon and spa software for appointments, point of sale, clients, staff and reporting.',
        publisher: { '@type': 'Organization', name: 'Mettle Technologies' },
      }) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org', '@type': 'Organization', name: 'SnipForce', url: 'https://snip-force.com',
        logo: 'https://snip-force.com/icon-512.png',
      }) }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
        '@context': 'https://schema.org', '@type': 'WebSite', name: 'SnipForce', url: 'https://snip-force.com',
      }) }} />
    </MarketingShell>
  )
}

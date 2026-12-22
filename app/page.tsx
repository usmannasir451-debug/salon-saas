import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CalendarRange, CreditCard, Users, BarChart3, Store, Crown, ShieldCheck, Globe2, Smartphone, ListOrdered, Moon, Package, UserSearch } from 'lucide-react'
import { ProductPreview } from '@/components/marketing/ProductPreview'
import { CheckList, CtaBand, PrimaryCta, SecondaryCta, SectionHeading } from '@/components/marketing/Blocks'
import { FAQ, FEATURES, INDUSTRIES } from '@/lib/marketing/content'
import { MarketingShell } from '@/components/marketing/MarketingShell'

export const metadata: Metadata = {
  title: { absolute: 'SnipForce — Salon & Spa Software: Booking, Walk-in Queue, POS and Staff' },
  alternates: { canonical: '/' },
}

const MODULES = [
  { icon: CalendarRange, title: 'Calendar & appointments', body: 'Day, week and staff views with drag-and-drop.', href: '/features/calendar' },
  { icon: Globe2, title: 'Online booking', body: 'Your own page, real availability, 24/7.', href: '/features/online-booking' },
  { icon: ListOrdered, title: 'Walk-in queue', body: 'Self check-in, live waits, TV calling.', href: '/features/walk-in-queue' },
  { icon: CreditCard, title: 'Checkout & payments', body: 'Fast POS with any payment method.', href: '/features/pos' },
  { icon: Crown, title: 'Memberships & loyalty', body: 'Plans, packages, points and gift cards.', href: '/features/memberships' },
  { icon: UserSearch, title: 'Client profiles', body: 'Every visit, point and package in one place.', href: '/features/clients' },
  { icon: Users, title: 'Staff & payroll', body: 'Roles, commission, attendance, photos.', href: '/features/staff' },
  { icon: Package, title: 'Inventory & purchasing', body: 'Stock, purchase orders and deliveries.', href: '/features/inventory' },
  { icon: Store, title: 'Multiple locations', body: 'Per-location access, hours and queues.', href: '/features/multi-location' },
  { icon: BarChart3, title: 'Reports & P&L', body: 'Sales, queue reports and profit & loss.', href: '/features/reporting' },
]

// A day at the salon: the product story, in the order the day happens
const DAY = [
  { time: '9:00 AM', label: 'Before you open', f: 'online-booking', kind: 'booking', title: 'The diary filled itself overnight',
    body: 'While you slept, clients booked from your own page — picking services, the team member they like (with their photo) and only times that are genuinely free. A colour with one stylist and a blow-dry with another? Planned back to back.',
    points: ['Real availability from your hours and calendar', 'Different team member per service', 'Email confirmations and reminders'] },
  { time: '12:30 PM', label: 'Walk-ins arrive', f: 'walk-in-queue', kind: 'queue', title: 'Walk-ins check themselves in',
    body: 'A tablet at reception or a QR poster on the door: customers choose their service, see a live wait for each stylist and join in seconds. They get a private link to follow their place on their own phone — and can wait at the café next door.',
    points: ['Live waiting time per stylist', 'Private tracking link, shareable to WhatsApp', 'Walk-ins never clash with bookings'] },
  { time: '6:15 PM', label: 'The evening rush', f: 'walk-in-queue', kind: 'tv', title: 'Numbers called on the TV, not across the room',
    body: 'Your waiting-area TV shows who’s being called and exactly where to go — “Chair 2 · Jordan” — and who’s next. Stylists call, start and finish from their own phone, so the front desk can focus on the people in front of them.',
    points: ['TV screen with a chime and join QR', 'My queue on every stylist’s phone', 'First name and initial only — never phone numbers'] },
  { time: '8:40 PM', label: 'At the desk', f: 'pos', kind: 'pos', title: 'Checkout in seconds, everything linked',
    body: 'Finished customers appear under “Ready to pay”. One click opens checkout with the client, services and stylist filled in. Redeem a membership or points, sell a gift card, and take payment however they like.',
    points: ['Memberships, packages, loyalty and gift cards', 'Commission and stock updated automatically', 'Branded receipts with tax'] },
  { time: '2:30 AM', label: 'After closing', f: 'reporting', kind: 'reports', title: 'Close the day knowing your numbers',
    body: 'Yes, even at 2:30 in the morning — late hours count as the day you opened. See sales by payment method, queue waiting times, staff performance and profit & loss, then reorder low stock with a purchase order sent by email or WhatsApp.',
    points: ['Sales, tips and profit & loss', 'Walk-in waits and busiest hours', 'Purchase orders and deliveries'] },
] as const

const NAMES = [
  { name: 'Ayesha', tone: 'from-[#f472b6] to-[#db2777]', pos: 'left-[1%] top-[30%]', arrow: 'right' },
  { name: 'Bilal', tone: 'from-[#8b5cf6] to-[#6d28d9]', pos: 'right-[9%] top-[8%]', arrow: 'left' },
  { name: 'Sana', tone: 'from-[#34d399] to-[#059669]', pos: 'right-[4%] top-[72%]', arrow: 'left' },
] as const

export default function HomePage() {
  return (
    <MarketingShell>
      {/* Hero: centred story line, the product right underneath */}
      <section className="relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(700px_420px_at_8%_12%,#cdeefa_0%,transparent_60%),radial-gradient(800px_460px_at_92%_20%,#e2d4f6_0%,transparent_60%),radial-gradient(700px_420px_at_50%_100%,#f7cfe0_0%,transparent_65%)]" aria-hidden />
        <div className="absolute inset-0 bg-[linear-gradient(rgb(31_29_79/0.045)_1px,transparent_1px),linear-gradient(90deg,rgb(31_29_79/0.045)_1px,transparent_1px)] [background-size:56px_56px] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_75%)]" aria-hidden />
        <div className="sf-container relative pt-16 pb-10 text-center sm:pt-24">
          <div className="relative mx-auto max-w-4xl">
            {NAMES.map((n) => (
              <span key={n.name} aria-hidden className={`pointer-events-none absolute hidden lg:block ${n.pos}`}>
                <span className={`relative inline-flex rounded-full bg-gradient-to-b ${n.tone} px-3.5 py-1.5 text-sm font-medium text-white shadow-[0_8px_20px_-8px_rgb(0_0_0/0.35)]`}>
                  {n.name}
                  <svg viewBox="0 0 12 12" className={`absolute -top-3 h-3.5 w-3.5 ${n.arrow === 'left' ? '-left-2 rotate-0' : '-right-2 -scale-x-100'}`}><path d="M1 1l10 4-4 1.5L5.5 11z" className="fill-current text-inherit" style={{ color: 'inherit' }} fill="currentColor" /></svg>
                </span>
              </span>
            ))}
            <p className="mx-auto inline-flex items-center gap-2 rounded-full border border-sf-line bg-white/70 px-3 py-1 text-sm text-sf-muted backdrop-blur">
              <span className="h-1.5 w-1.5 rounded-full bg-sf-green" /> New: walk-in queue, TV calling and late-night hours
            </p>
            <h1 className="mt-6 font-display text-[2.7rem] font-extrabold leading-[1.04] tracking-[-0.03em] text-sf-ink sm:text-6xl lg:text-7xl">
              The calm way to run a busy salon
            </h1>
            <p className="mx-auto mt-6 max-w-2xl text-lg leading-8 text-sf-muted">
              Bookings, walk-ins, checkout, your team and your numbers — in one place. From the first online booking at 9 AM to the last checkout at 2 AM.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <PrimaryCta>Start free trial</PrimaryCta>
              <SecondaryCta>Book a demo</SecondaryCta>
            </div>
            <p className="mt-4 text-sm text-sf-muted">7-day free trial · No charge until it ends · Cancel anytime</p>
          </div>
          <div className="relative mx-auto mt-14 max-w-5xl">
            <div aria-hidden className="absolute -inset-x-6 -inset-y-5 rounded-[2rem] border border-white/80 bg-white/40 shadow-[0_40px_80px_-40px_rgb(31_29_79/0.45)] backdrop-blur-sm" />
            <div className="relative grid gap-4 text-left lg:grid-cols-[1.35fr_1fr]">
              <ProductPreview kind="calendar" />
              <div className="hidden lg:block"><ProductPreview kind="queue" /></div>
            </div>
          </div>
        </div>
      </section>

      {/* Facts strip (true statements only) */}
      <section className="border-y border-sf-line bg-white">
        <div className="sf-container grid grid-cols-2 gap-6 py-8 text-sm md:grid-cols-4">
          {[
            [Store, 'One location or many', 'Access, hours and queues per branch'],
            [Moon, 'Open past midnight', 'Late hours stay on the right day'],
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

      {/* The story: a day at the salon */}
      <section className="sf-container pt-20 sm:pt-28">
        <SectionHeading center eyebrow="A day with SnipForce" title="One system, from opening to the last checkout" intro="Follow a Saturday at a busy salon — and see where each part of SnipForce does the work for you." />
      </section>
      <div className="relative">
        <div aria-hidden className="absolute top-0 bottom-0 left-1/2 hidden w-px -translate-x-1/2 bg-gradient-to-b from-transparent via-sf-line to-transparent lg:block" />
        {DAY.map((d, i) => (
          <section key={d.time} className="sf-container relative grid items-center gap-10 py-14 lg:grid-cols-2 lg:gap-20 lg:py-20">
            <span aria-hidden className="absolute top-1/2 left-1/2 hidden h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-sf-blue shadow lg:block" />
            <div className={i % 2 ? 'lg:order-2' : ''}>
              <p className="flex items-center gap-2 text-sm">
                <span className="rounded-full bg-sf-navy px-2.5 py-1 font-semibold tabular-nums text-white">{d.time}</span>
                <span className="font-medium text-sf-muted">{d.label}</span>
              </p>
              <h2 className="mt-4 font-display text-3xl font-bold tracking-tight text-sf-ink sm:text-4xl">{d.title}</h2>
              <p className="mt-4 text-lg leading-8 text-sf-muted">{d.body}</p>
              <CheckList items={[...d.points]} className="mt-6" />
              <Link href={`/features/${d.f}`} className="mt-7 inline-flex items-center gap-1 font-semibold text-sf-blue hover:underline">See how it works <ArrowRight className="h-4 w-4" /></Link>
            </div>
            <ProductPreview kind={d.kind} />
          </section>
        ))}
      </div>

      {/* Built for late nights */}
      <section className="relative mt-10 overflow-hidden bg-[#12112b] text-white">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(600px_300px_at_85%_0%,rgb(109_99_242/0.35),transparent_70%),radial-gradient(500px_300px_at_0%_100%,rgb(244_114_182/0.18),transparent_70%)]" />
        <div className="sf-container relative grid gap-12 py-20 lg:grid-cols-[1fr_1.1fr] lg:items-center">
          <div>
            <p className="inline-flex items-center gap-2 text-sm font-semibold text-[#c4b5fd]"><Moon className="h-4 w-4" /> Built for how salons really work</p>
            <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">Open till 3 AM? Closed for a break in the afternoon? SnipForce keeps up.</h2>
            <p className="mt-4 text-lg leading-8 text-white/70">Set opening hours that run past midnight and two sessions a day, per location. Bookings, the walk-in queue and waiting times all follow the same hours — and after-midnight time counts as the day you opened.</p>
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {[['Late-night hours', '11 AM to 3 AM, saved on the right date.'], ['Two sessions a day', 'Close for a break; nobody is booked into it.'], ['WhatsApp-friendly', 'Customers and suppliers get links they can share.'], ['Every branch its own way', 'Own hours, queue, TV screen and team access.']].map(([t, b]) => (
                <div key={t} className="rounded-xl border border-white/10 bg-white/[0.04] p-4"><p className="font-semibold">{t}</p><p className="mt-1 text-sm text-white/65">{b}</p></div>
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-6">
            <p className="text-sm font-semibold">Saturday · Gulberg</p>
            <div className="mt-6 space-y-5 text-sm">
              {[['First half', 11, 15], ['Second half', 17, 27]].map(([l, a, b]) => (
                <div key={l as string}>
                  <div className="flex justify-between text-white/70"><span>{l as string}</span><span>{a === 11 ? '11:00 AM – 3:00 PM' : '5:00 PM – 3:00 AM (next day)'}</span></div>
                  <div className="relative mt-2 h-3 rounded-full bg-white/10">
                    <div className="absolute inset-y-0 rounded-full bg-gradient-to-r from-[#8b5cf6] to-[#f472b6]" style={{ left: `${(((a as number) - 9) / 20) * 100}%`, width: `${(((b as number) - (a as number)) / 20) * 100}%` }} />
                  </div>
                </div>
              ))}
              <div className="flex justify-between text-[11px] text-white/45"><span>9 AM</span><span>3 PM</span><span>9 PM</span><span>Midnight</span><span>5 AM</span></div>
            </div>
            <div className="mt-6 rounded-xl bg-white/[0.06] p-4 text-sm">
              <p className="text-white/60">After midnight</p>
              <div className="mt-2 flex flex-wrap gap-2">{['12:00 AM', '12:30 AM', '1:00 AM', '1:30 AM', '2:00 AM'].map((t) => <span key={t} className="rounded-lg border border-white/15 px-2.5 py-1">{t}</span>)}</div>
              <p className="mt-3 text-xs text-white/50">A 1 AM booking from Saturday’s page is saved on Sunday at 1 AM — never on the wrong day.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Everything connected */}
      <section className="sf-container py-20 sm:py-24">
        <SectionHeading eyebrow="Everything connected" title="Every part of your business, on the same records" intro="A booking, a walk-in and a sale all update the same client, stock, commission and reports — so your numbers always agree." />
        <div className="mt-12 grid gap-px overflow-hidden rounded-2xl border border-sf-line bg-sf-line sm:grid-cols-2 lg:grid-cols-5">
          {MODULES.map((m) => (
            <Link key={m.title} href={m.href} className="group bg-white p-5 transition-colors hover:bg-sf-soft">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#efedfb] to-[#fbe7f1] text-sf-blue"><m.icon className="h-5 w-5" /></span>
              <h3 className="mt-4 font-display text-[15px] font-bold text-sf-ink">{m.title}</h3>
              <p className="mt-1 text-sm leading-6 text-sf-muted">{m.body}</p>
              <span className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-sf-blue opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">Learn more <ArrowRight className="h-4 w-4" /></span>
            </Link>
          ))}
        </div>
      </section>

      {/* Inventory */}
      <section className="bg-sf-soft">
        <div className="sf-container grid items-center gap-12 py-20 lg:grid-cols-2">
          <div>
            <p className="sf-eyebrow">Inventory & purchasing</p>
            <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-sf-ink sm:text-4xl">Never run out of the product your clients ask for</h2>
            <p className="mt-4 text-lg leading-8 text-sf-muted">Stock goes down by itself as products are sold or used in services. Turn low stock into a purchase order in one click, share it with your supplier, and record exactly what arrived — part, all or more.</p>
            <CheckList items={['Stock per location, retail and salon-use', 'Purchase orders by email or WhatsApp link', 'Goods received notes with changed prices']} className="mt-6" />
            <Link href="/features/inventory" className="mt-7 inline-flex items-center gap-1 font-semibold text-sf-blue hover:underline">Explore inventory <ArrowRight className="h-4 w-4" /></Link>
          </div>
          <ProductPreview kind="inventory" />
        </div>
      </section>

      {/* Multi-location */}
      <section className="sf-container py-20 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr] lg:items-center">
          <div>
            <SectionHeading eyebrow="Growing businesses" title="From one chair to many locations" intro="Add locations as you grow. Owners see everything; each user sees only the locations they’re given — enforced on the server, not just hidden. Hours, queues, TV screens, payroll and expenses are all per location." />
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {[['Roles you control', 'Built-in roles or your own, with page-by-page permissions.'], ['Your brand', 'Your logo and colour across the app your team uses.'], ['Regional settings', 'Currency, tax, time zone and date format per business.'], ['Clean handover', 'Check-in, checkout and payroll all linked to the right person.']].map(([t, b]) => (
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
        description: 'Salon and spa software for online booking, walk-in queues, point of sale, clients, staff, inventory and reporting.',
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

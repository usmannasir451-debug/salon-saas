import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, CalendarRange, CreditCard, Users, BarChart3, Globe2, ListOrdered, Package, UserSearch } from 'lucide-react'
import { CountUp, Reveal } from '@/components/marketing/Motion'
import { QueueDemo } from '@/components/marketing/QueueDemo'
import { CalendarDemo } from '@/components/marketing/CalendarDemo'
import { ProductPreview } from '@/components/marketing/ProductPreview'
import { CheckList, CtaBand, PrimaryCta, SecondaryCta, SectionHeading } from '@/components/marketing/Blocks'
import { FAQ, INDUSTRIES } from '@/lib/marketing/content'
import { MarketingShell } from '@/components/marketing/MarketingShell'

export const metadata: Metadata = {
  title: { absolute: 'SnipForce — Salon & Spa Software: Booking, Walk-in Queue, POS and Staff' },
  alternates: { canonical: '/' },
}

// The core of SnipForce, in order of what a salon runs on every day
const CORE = [
  { id: 'appointments', icon: CalendarRange, label: 'Appointments' },
  { id: 'online-booking', icon: Globe2, label: 'Online booking' },
  { id: 'queue', icon: ListOrdered, label: 'Walk-in queue' },
  { id: 'checkout', icon: CreditCard, label: 'Checkout' },
  { id: 'clients', icon: UserSearch, label: 'Clients' },
  { id: 'team', icon: Users, label: 'Staff' },
  { id: 'inventory', icon: Package, label: 'Inventory' },
  { id: 'insights', icon: BarChart3, label: 'Insights' },
] as const

function Chapter({ id, kicker, title, body, points, href, cta, visual, flip }: {
  id: string; kicker: string; title: string; body: string; points: string[]; href: string; cta: string; visual: React.ReactNode; flip?: boolean
}) {
  return (
    <section id={id} className="sf-container grid scroll-mt-24 items-center gap-10 py-16 lg:grid-cols-2 lg:gap-20 lg:py-24">
      <div className={flip ? 'lg:order-2' : ''}>
        <p className="text-sm font-semibold text-sf-blue">{kicker}</p>
        <h2 className="mt-3 font-display text-3xl font-bold tracking-[-0.02em] text-sf-ink sm:text-[2.6rem] sm:leading-[1.1]">{title}</h2>
        <p className="mt-5 text-lg leading-8 text-sf-muted">{body}</p>
        <CheckList items={points} className="mt-7" />
        <Link href={href} className="mt-8 inline-flex items-center gap-1.5 font-semibold text-sf-blue hover:underline">{cta} <ArrowRight className="h-4 w-4" /></Link>
      </div>
      <Reveal>{visual}</Reveal>
    </section>
  )
}

export default function HomePage() {
  return (
    <MarketingShell>
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(900px_520px_at_78%_30%,#ebe6fb_0%,transparent_65%),radial-gradient(600px_380px_at_0%_0%,#f2f7fd_0%,transparent_70%)]" />
        <div className="sf-container relative grid items-center gap-14 pt-16 pb-20 sm:pt-20 lg:grid-cols-[0.95fr_1.1fr] lg:gap-10 lg:pt-24 lg:pb-28">
          <div className="sf-hero-in">
            <h1 className="font-display text-[2.9rem] font-extrabold leading-[1.02] tracking-[-0.035em] text-balance text-sf-ink sm:text-6xl lg:text-[4.4rem]">
              The calm way to run a busy salon
            </h1>
            <p className="mt-7 max-w-xl text-lg leading-8 text-sf-muted sm:text-xl sm:leading-9">
              Appointments, online booking, walk-in queues and checkout in one system — so your front desk stays calm on the busiest day of the week.
            </p>
            <div className="mt-9 flex flex-wrap gap-3">
              <PrimaryCta>Book a demo</PrimaryCta>
              <SecondaryCta href="/contact">Contact us</SecondaryCta>
            </div>
            <p className="mt-5 text-sm text-sf-muted">A 30-minute walkthrough with our team. We set it up with you.</p>
          </div>

          <div className="relative lg:-mr-24 xl:-mr-40">
            <div className="sf-hero-in [animation-delay:120ms] lg:[transform:perspective(1800px)_rotateY(-10deg)_rotateX(4deg)] lg:[transform-origin:left_center]">
              <ProductPreview kind="calendar" />
            </div>
            <div role="img" aria-label="Walk-in queue status — SnipForce interface preview"
              className="sf-hero-in absolute -bottom-10 left-3 w-[250px] rounded-2xl border border-sf-line bg-white p-4 text-xs shadow-[0_30px_60px_-24px_rgba(31,29,79,.45)] [animation-delay:320ms] sm:left-[-28px] lg:-bottom-14 lg:left-[10%]">
              <div className="flex items-center justify-between"><span className="font-semibold text-sf-ink">Walk-in queue</span><span className="rounded-full bg-sf-green-tint px-2 py-0.5 font-semibold text-sf-green">Live</span></div>
              <div className="mt-3 flex items-center gap-3 rounded-xl bg-sf-navy px-3 py-2.5 text-white">
                <span className="font-display text-2xl font-extrabold tabular-nums">14</span>
                <span><span className="block font-semibold">Now calling</span><span className="text-white/70">Chair 2 · Jordan</span></span>
              </div>
              <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
                {[['Waiting', '3'], ['In service', '2'], ['Avg. wait', '12m']].map(([l, v]) => <div key={l} className="rounded-lg bg-sf-soft py-1.5"><p className="text-sm font-bold text-sf-ink">{v}</p><p className="text-[10px] text-sf-muted">{l}</p></div>)}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* What SnipForce covers — doubles as a jump menu */}
      <nav aria-label="Product overview" className="border-y border-sf-line bg-white">
        <div className="sf-container">
          <p className="pt-6 text-center text-sm text-sf-muted">One system for everything that happens in your salon</p>
          <ul className="grid grid-cols-4 gap-y-2 py-5 sm:grid-cols-8">
            {CORE.map((c) => (
              <li key={c.id}>
                <a href={`#${c.id}`} className="group flex flex-col items-center gap-2 rounded-xl px-1 py-2 text-center transition-colors hover:bg-sf-soft">
                  <c.icon className="h-5 w-5 text-sf-muted transition-colors group-hover:text-sf-blue" strokeWidth={1.7} />
                  <span className="text-[13px] font-medium text-sf-ink">{c.label}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </nav>

      {/* Before they arrive */}
      <Chapter id="appointments" kicker="Appointments" title="Your whole day on one calendar"
        body="Every team member side by side, with working hours and time off shaded in. Move a booking by dragging it — SnipForce checks for clashes first — and check the client in when they arrive."
        points={['Day, week and month views, per team member', 'Drag to reschedule, with clash and time-off checks', 'Automatic email reminders to cut no-shows']}
        href="/features/calendar" cta="Explore the calendar" visual={<CalendarDemo />} />

      <Chapter id="online-booking" flip kicker="Online booking" title="Clients book themselves, around the clock"
        body="Your own booking page, with your logo and name, showing only times that are genuinely free. Clients choose their services and team member, and the booking lands on your calendar — nothing to re-type."
        points={['Real availability from hours and the calendar', 'Several services with different team members in one visit', 'Confirm automatically or approve each booking']}
        href="/features/online-booking" cta="Explore online booking" visual={<ProductPreview kind="booking" />} />

      {/* The queue — SnipForce's strongest feature gets the stage */}
      <section id="queue" className="relative scroll-mt-16 overflow-hidden bg-sf-navy text-white">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(800px_400px_at_80%_-10%,rgb(109_99_242/0.35),transparent_70%)]" />
        <div className="sf-container relative py-20 sm:py-28">
          <div className="max-w-3xl">
            <p className="text-sm font-semibold text-[#c4bdfb]">Walk-in queue</p>
            <h2 className="mt-3 font-display text-4xl font-bold tracking-[-0.025em] sm:text-5xl sm:leading-[1.05]">Walk-ins without the crowd at the front desk</h2>
            <p className="mt-5 max-w-2xl text-lg leading-8 text-white/70">Customers check themselves in, wait wherever they like and get called on your TV. Your team runs the queue from the desk or the chair — and walk-ins never collide with booked appointments.</p>
          </div>
          <div className="mt-14"><QueueDemo /></div>
          <div className="mt-16 grid gap-px overflow-hidden rounded-2xl bg-white/10 sm:grid-cols-3">
            {[
              ['One planner for bookings and walk-ins', 'Waits are worked out from real appointments, so nobody is promised a chair that’s already booked.'],
              ['Fair by design', 'Customers can ask for a team member or take the first free one. Missed turns follow rules you set.'],
              ['Queue reports', 'Average waits, busiest hours, who served whom — and walk-in sales from completed checkouts.'],
            ].map(([t, b]) => (
              <div key={t} className="bg-sf-navy p-6"><p className="font-semibold">{t}</p><p className="mt-2 text-[15px] leading-6 text-white/60">{b}</p></div>
            ))}
          </div>
          <Link href="/features/walk-in-queue" className="mt-10 inline-flex items-center gap-1.5 font-semibold text-white hover:underline">See how the queue works <ArrowRight className="h-4 w-4" /></Link>
        </div>
      </section>

      {/* At the desk */}
      <Chapter id="checkout" kicker="Point of sale" title="Checkout in seconds, everything accounted for"
        body="Finished appointments and walk-ins arrive ready to bill, with the client, services and team member filled in. Redeem a membership or points, sell a gift card and take payment however the client prefers."
        points={['Memberships, packages, loyalty and gift cards at the till', 'Cash, card, transfer or any method you set up', 'Commission and stock update with every sale']}
        href="/features/pos" cta="Explore checkout" visual={<ProductPreview kind="pos" />} />

      <Chapter id="clients" flip kicker="Clients" title="Know every client the moment they walk in"
        body="Type a phone number and their profile appears: visit history, spend, loyalty points and active memberships. Every booking, walk-in and sale lands on the right record automatically."
        points={['Full visit and spend history', 'Loyalty points and memberships that sell repeat visits', 'Export your client list whenever you want']}
        href="/features/clients" cta="Explore client profiles" visual={<ProductPreview kind="memberships" />} />

      {/* Behind the scenes: team, stock, numbers */}
      <section className="border-t border-sf-line bg-sf-soft">
        <div className="sf-container py-20 sm:py-28">
          <SectionHeading center title="Run the business behind the chairs" intro="Your team, your stock and your numbers — connected to every appointment, walk-in and sale, so nothing needs re-entering." />

          <div id="insights" className="mt-14 scroll-mt-24 overflow-hidden rounded-3xl border border-sf-line bg-white">
            <div className="grid lg:grid-cols-[0.9fr_1.1fr]">
              <div className="p-8 sm:p-10">
                <p className="text-sm font-semibold text-sf-blue">Business insights</p>
                <h3 className="mt-3 font-display text-2xl font-bold tracking-tight text-sf-ink sm:text-3xl">See how the business is really doing</h3>
                <p className="mt-4 text-[17px] leading-7 text-sf-muted">Revenue, appointments and walk-ins for any period, compared with the last one. Sales by payment method, staff performance and a built-in profit & loss.</p>
                <Link href="/features/reporting" className="mt-6 inline-flex items-center gap-1.5 font-semibold text-sf-blue hover:underline">Explore reports <ArrowRight className="h-4 w-4" /></Link>
              </div>
              <Reveal className="border-t border-sf-line p-6 sm:p-8 lg:border-t-0 lg:border-l">
                <div role="img" aria-label="Dashboard — SnipForce interface preview" className="text-xs">
                  <div className="flex items-center justify-between"><span className="font-semibold text-sf-ink">This month</span><span className="text-sf-muted">vs last month</span></div>
                  <div className="mt-3 grid grid-cols-3 gap-2.5">
                    {[['Revenue', 24180, '$', '+12%'], ['Appointments', 312, '', '+8%'], ['Walk-ins served', 146, '', '+15%']].map(([l, v, pre, d]) => (
                      <div key={l as string} className="rounded-xl border border-sf-line p-3">
                        <p className="text-sf-muted">{l as string}</p>
                        <p className="mt-1 font-display text-xl font-bold text-sf-ink"><CountUp to={v as number} prefix={pre as string} /></p>
                        <p className="font-semibold text-sf-green">{d as string}</p>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 rounded-xl border border-sf-line p-3">
                    <p className="font-semibold text-sf-ink">Revenue by team member</p>
                    {[['Sofia', 92, '$7,310'], ['Amira', 81, '$6,420'], ['Jordan', 63, '$4,980'], ['Leo', 41, '$3,240']].map(([n, w, v]) => (
                      <div key={n as string} className="mt-2.5 flex items-center gap-3"><span className="w-12 text-sf-muted">{n}</span><span className="h-2 flex-1 rounded-full bg-sf-soft"><span className="block h-2 rounded-full bg-sf-blue" style={{ width: `${w}%` }} /></span><span className="w-14 text-right font-semibold text-sf-ink">{v}</span></div>
                    ))}
                  </div>
                </div>
              </Reveal>
            </div>
          </div>

          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <div id="team" className="scroll-mt-24 overflow-hidden rounded-3xl border border-sf-line bg-white">
              <div className="p-8 pb-6">
                <p className="text-sm font-semibold text-sf-blue">Staff management</p>
                <h3 className="mt-3 font-display text-2xl font-bold tracking-tight text-sf-ink">A team that runs itself</h3>
                <p className="mt-3 text-[16px] leading-7 text-sf-muted">Schedules and time off, the services each person does, roles and permissions, attendance and payroll with commission calculated for you.</p>
                <Link href="/features/staff" className="mt-5 inline-flex items-center gap-1.5 font-semibold text-sf-blue hover:underline">Explore staff <ArrowRight className="h-4 w-4" /></Link>
              </div>
              <Reveal className="px-6 pb-6"><ProductPreview kind="staff" /></Reveal>
            </div>
            <div id="inventory" className="scroll-mt-24 overflow-hidden rounded-3xl border border-sf-line bg-white">
              <div className="p-8 pb-6">
                <p className="text-sm font-semibold text-sf-blue">Inventory</p>
                <h3 className="mt-3 font-display text-2xl font-bold tracking-tight text-sf-ink">Never run out of what clients ask for</h3>
                <p className="mt-3 text-[16px] leading-7 text-sf-muted">Stock goes down as products are sold or used in services. Low-stock alerts become purchase orders, and deliveries update stock and costs.</p>
                <Link href="/features/inventory" className="mt-5 inline-flex items-center gap-1.5 font-semibold text-sf-blue hover:underline">Explore inventory <ArrowRight className="h-4 w-4" /></Link>
              </div>
              <Reveal className="px-6 pb-6"><ProductPreview kind="inventory" /></Reveal>
            </div>
          </div>
        </div>
      </section>

      {/* Multi-location */}
      <section className="sf-container py-20 sm:py-24">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr] lg:items-center">
          <div>
            <SectionHeading eyebrow="Growing businesses" title="From one chair to many locations" intro="Add locations as you grow. Owners see everything; each person only sees the locations they’re given. Every location has its own calendar, queue, team and reports." />
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              {[['Roles you control', 'Built-in roles or your own, with page-by-page permissions.'], ['Your brand', 'Your logo on the booking page, receipts, client emails and in the app.']].map(([t, b]) => (
                <div key={t} className="rounded-xl border border-sf-line p-4"><p className="font-semibold text-sf-ink">{t}</p><p className="mt-1 text-sm text-sf-muted">{b}</p></div>
              ))}
            </div>
          </div>
          <Reveal><ProductPreview kind="locations" /></Reveal>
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
        <div className="mt-10 flex justify-center gap-3"><PrimaryCta>Book a demo</PrimaryCta><SecondaryCta href="/contact">Contact us</SecondaryCta></div>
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

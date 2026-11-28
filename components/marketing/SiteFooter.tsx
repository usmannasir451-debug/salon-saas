import Link from 'next/link'
import { Logo } from '@/components/brand/Logo'
import { FEATURES, INDUSTRIES } from '@/lib/marketing/content'

export function SiteFooter() {
  return (
    <footer className="border-t border-sf-line bg-white">
      <div className="sf-container grid gap-10 py-14 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-xs text-sm leading-6 text-sf-muted">Salon and spa software for appointments, point of sale, clients, staff and reporting.</p>
          <p className="mt-6 text-sm text-sf-muted">
            A product by{' '}
            <a href="https://mettletechnologies.com" target="_blank" rel="noreferrer" className="font-semibold text-sf-ink hover:text-sf-blue">Mettle Technologies</a>
          </p>
          <a href="mailto:hello@mettletechnologies.com" className="mt-1 block text-sm text-sf-muted hover:text-sf-ink">hello@mettletechnologies.com</a>
        </div>
        <div>
          <p className="text-sm font-semibold text-sf-ink">Product</p>
          <ul className="mt-4 space-y-2.5 text-sm">
            <li><Link href="/product" className="text-sf-muted hover:text-sf-ink">Overview</Link></li>
            {FEATURES.slice(0, 7).map((f) => <li key={f.slug}><Link href={`/features/${f.slug}`} className="text-sf-muted hover:text-sf-ink">{f.nav}</Link></li>)}
          </ul>
        </div>
        <div>
          <p className="text-sm font-semibold text-sf-ink">Businesses</p>
          <ul className="mt-4 space-y-2.5 text-sm">
            {INDUSTRIES.map((i) => <li key={i.slug}><Link href={`/industries/${i.slug}`} className="text-sf-muted hover:text-sf-ink">{i.name}</Link></li>)}
          </ul>
        </div>
        <div>
          <p className="text-sm font-semibold text-sf-ink">Company</p>
          <ul className="mt-4 space-y-2.5 text-sm">
            {[['/pricing', 'Pricing'], ['/about', 'About SnipForce'], ['/contact', 'Contact us'], ['/demo', 'Book a demo'], ['/login', 'Log in'], ['/signup', 'Start free trial']].map(([h, l]) => <li key={h}><Link href={h} className="text-sf-muted hover:text-sf-ink">{l}</Link></li>)}
          </ul>
        </div>
      </div>
      <div className="border-t border-sf-line">
        <div className="sf-container flex flex-col gap-2 py-6 text-xs text-sf-muted sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} Mettle Technologies LLC. SnipForce is a product of Mettle Technologies.</p>
          <div className="flex gap-4"><Link href="/legal/privacy" className="hover:text-sf-ink">Privacy</Link><Link href="/legal/terms" className="hover:text-sf-ink">Terms</Link></div>
        </div>
      </div>
    </footer>
  )
}

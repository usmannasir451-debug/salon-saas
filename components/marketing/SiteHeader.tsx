'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronDown, Menu, X } from 'lucide-react'
import { Logo } from '@/components/brand/Logo'
import { FEATURES, INDUSTRIES } from '@/lib/marketing/content'
import { cn } from '@/lib/utils'

const GROUPS = ['Front desk', 'Clients', 'Team & business'] as const

export function SiteHeader() {
  const pathname = usePathname()
  const [open, setOpen] = useState<null | 'product' | 'industries'>(null)
  const [mobile, setMobile] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => { setOpen(null); setMobile(false) }, [pathname])
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null)
    const onClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null) }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onClick)
    return () => { window.removeEventListener('scroll', onScroll); window.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onClick) }
  }, [])

  const link = 'rounded-md px-3 py-2 text-[15px] font-medium text-sf-ink-2 hover:text-sf-ink'

  return (
    <header ref={ref} className={cn('sticky top-0 z-50 bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/80', scrolled ? 'border-b border-sf-line' : 'border-b border-transparent')}>
      <div className="sf-container flex h-16 items-center gap-6">
        <Logo />
        <nav aria-label="Main" className="hidden flex-1 items-center gap-1 lg:flex">
          <button aria-expanded={open === 'product'} onClick={() => setOpen(open === 'product' ? null : 'product')} className={cn(link, 'inline-flex items-center gap-1')}>
            Product <ChevronDown className={cn('h-4 w-4 transition-transform', open === 'product' && 'rotate-180')} />
          </button>
          <button aria-expanded={open === 'industries'} onClick={() => setOpen(open === 'industries' ? null : 'industries')} className={cn(link, 'inline-flex items-center gap-1')}>
            Businesses <ChevronDown className={cn('h-4 w-4 transition-transform', open === 'industries' && 'rotate-180')} />
          </button>
          <Link href="/pricing" className={link}>Pricing</Link>
          <Link href="/about" className={link}>About</Link>
          <Link href="/contact" className={link}>Contact</Link>
        </nav>
        <div className="ml-auto hidden items-center gap-2 lg:flex">
          <Link href="/login" className={link}>Log in</Link>
          <Link href="/demo" className="inline-flex h-10 items-center rounded-lg border border-sf-line px-4 text-[15px] font-semibold text-sf-ink hover:border-sf-ink-2">Book a demo</Link>
          <Link href="/signup" className="inline-flex h-10 items-center rounded-lg bg-sf-blue px-4 text-[15px] font-semibold text-white hover:bg-sf-blue-dark">Start free trial</Link>
        </div>
        <button className="ml-auto flex h-10 w-10 items-center justify-center lg:hidden" aria-label={mobile ? 'Close menu' : 'Open menu'} onClick={() => setMobile(!mobile)}>
          {mobile ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {open === 'product' && (
        <div className="absolute inset-x-0 top-16 hidden border-b border-sf-line bg-white shadow-[0_16px_32px_-16px_rgba(16,24,40,.18)] lg:block">
          <div className="sf-container grid grid-cols-4 gap-8 py-8">
            {GROUPS.map((g) => (
              <div key={g}>
                <p className="sf-eyebrow text-sf-muted">{g}</p>
                <ul className="mt-3 space-y-1">
                  {FEATURES.filter((f) => f.group === g).map((f) => (
                    <li key={f.slug}>
                      <Link href={`/features/${f.slug}`} className="block rounded-lg px-2 py-2 hover:bg-sf-soft">
                        <span className="block text-[15px] font-semibold text-sf-ink">{f.nav}</span>
                        <span className="block text-sm text-sf-muted">{f.navBlurb}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="rounded-xl bg-sf-soft p-5">
              <p className="font-display text-lg font-bold text-sf-ink">See it all working together</p>
              <p className="mt-1 text-sm text-sf-muted">A tour of how the calendar, checkout, clients and reporting connect.</p>
              <Link href="/product" className="mt-4 inline-flex text-sm font-semibold text-sf-blue hover:underline">Product overview →</Link>
            </div>
          </div>
        </div>
      )}
      {open === 'industries' && (
        <div className="absolute inset-x-0 top-16 hidden border-b border-sf-line bg-white shadow-[0_16px_32px_-16px_rgba(16,24,40,.18)] lg:block">
          <div className="sf-container grid grid-cols-4 gap-2 py-8">
            {INDUSTRIES.map((i) => (
              <Link key={i.slug} href={`/industries/${i.slug}`} className="rounded-lg px-3 py-2.5 hover:bg-sf-soft">
                <span className="block text-[15px] font-semibold text-sf-ink">{i.name}</span>
                <span className="block text-sm text-sf-muted">{i.short}</span>
              </Link>
            ))}
            <Link href="/industries" className="rounded-lg px-3 py-2.5 text-sm font-semibold text-sf-blue hover:bg-sf-soft">All businesses →</Link>
          </div>
        </div>
      )}

      {mobile && (
        <div className="max-h-[calc(100vh-4rem)] overflow-y-auto border-t border-sf-line bg-white lg:hidden">
          <div className="sf-container space-y-6 py-6">
            <div>
              <p className="sf-eyebrow text-sf-muted">Product</p>
              <ul className="mt-2 grid grid-cols-2 gap-1">
                <li><Link href="/product" className="block py-1.5 text-[15px] font-medium text-sf-ink">Overview</Link></li>
                {FEATURES.map((f) => <li key={f.slug}><Link href={`/features/${f.slug}`} className="block py-1.5 text-[15px] text-sf-ink-2">{f.nav}</Link></li>)}
              </ul>
            </div>
            <div>
              <p className="sf-eyebrow text-sf-muted">Businesses</p>
              <ul className="mt-2 grid grid-cols-2 gap-1">
                {INDUSTRIES.map((i) => <li key={i.slug}><Link href={`/industries/${i.slug}`} className="block py-1.5 text-[15px] text-sf-ink-2">{i.name}</Link></li>)}
              </ul>
            </div>
            <ul className="space-y-1 border-t border-sf-line pt-4">
              {[['/pricing', 'Pricing'], ['/about', 'About'], ['/contact', 'Contact'], ['/login', 'Log in']].map(([h, l]) => <li key={h}><Link href={h} className="block py-1.5 text-[15px] font-medium text-sf-ink">{l}</Link></li>)}
            </ul>
            <div className="grid gap-2">
              <Link href="/signup" className="flex h-11 items-center justify-center rounded-lg bg-sf-blue font-semibold text-white">Start free trial</Link>
              <Link href="/demo" className="flex h-11 items-center justify-center rounded-lg border border-sf-line font-semibold text-sf-ink">Book a demo</Link>
            </div>
          </div>
        </div>
      )}
    </header>
  )
}

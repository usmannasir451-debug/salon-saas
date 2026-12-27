import Link from 'next/link'
import { Check } from 'lucide-react'
import { cn } from '@/lib/utils'

export function SectionHeading({ eyebrow, title, intro, center, className }: { eyebrow?: string; title: string; intro?: string; center?: boolean; className?: string }) {
  return (
    <div className={cn(center && 'mx-auto text-center', 'max-w-2xl', className)}>
      {eyebrow && <p className="sf-eyebrow">{eyebrow}</p>}
      <h2 className="mt-3 font-display text-3xl font-bold tracking-tight text-sf-ink sm:text-4xl">{title}</h2>
      {intro && <p className="mt-4 text-lg leading-8 text-sf-muted">{intro}</p>}
    </div>
  )
}

export function CheckList({ items, className }: { items: string[]; className?: string }) {
  return (
    <ul className={cn('space-y-2.5', className)}>
      {items.map((i) => <li key={i} className="flex gap-2.5 text-[15px] text-sf-ink-2"><Check className="mt-0.5 h-5 w-5 shrink-0 text-sf-green" />{i}</li>)}
    </ul>
  )
}

export function PrimaryCta({ href = '/demo', children = 'Book a demo', className }: { href?: string; children?: React.ReactNode; className?: string }) {
  return <Link href={href} className={cn('inline-flex h-12 items-center justify-center rounded-xl bg-sf-blue px-6 text-base font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.15),0_10px_24px_-10px_rgb(60_53_145/0.7)] transition-colors hover:bg-sf-blue-dark', className)}>{children}</Link>
}
export function SecondaryCta({ href = '/demo', children = 'Book a demo', className, inverted }: { href?: string; children?: React.ReactNode; className?: string; inverted?: boolean }) {
  return <Link href={href} className={cn('inline-flex h-12 items-center justify-center rounded-xl border px-6 text-base font-semibold transition-colors', inverted ? 'border-white/30 text-white hover:bg-white/10' : 'border-sf-line bg-white/80 text-sf-ink backdrop-blur hover:border-sf-ink-2', className)}>{children}</Link>
}

export function CtaBand({ title = 'See SnipForce with your own services and team', body = 'Book a 30-minute walkthrough with our team. We’ll set SnipForce up around your services, team and locations.' }: { title?: string; body?: string }) {
  return (
    <section className="bg-sf-navy">
      <div className="sf-container flex flex-col items-start justify-between gap-8 py-16 md:flex-row md:items-center">
        <div className="max-w-xl">
          <h2 className="font-display text-3xl font-bold tracking-tight text-white">{title}</h2>
          <p className="mt-3 text-lg text-blue-100/80">{body}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link href="/demo" className="inline-flex h-12 items-center rounded-lg bg-white px-6 text-base font-semibold text-sf-navy hover:bg-blue-50">Book a demo</Link>
          <SecondaryCta inverted href="/contact">Contact us</SecondaryCta>
        </div>
      </div>
    </section>
  )
}

export function PageHero({ eyebrow, title, intro, children }: { eyebrow: string; title: string; intro: string; children?: React.ReactNode }) {
  return (
    <section className="border-b border-sf-line bg-gradient-to-b from-sf-soft to-white">
      <div className="sf-container py-16 sm:py-20">
        <p className="sf-eyebrow">{eyebrow}</p>
        <h1 className="mt-3 max-w-3xl font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">{title}</h1>
        <p className="mt-5 max-w-2xl text-lg leading-8 text-sf-muted">{intro}</p>
        {children}
      </div>
    </section>
  )
}

import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { INDUSTRIES } from '@/lib/marketing/content'
import { CtaBand, PageHero } from '@/components/marketing/Blocks'

export const metadata: Metadata = {
  title: 'Businesses we serve',
  description: 'SnipForce for hair salons, barbershops, spas, nail salons, beauty studios, med spas and massage studios.',
  alternates: { canonical: '/industries' },
}

export default function IndustriesPage() {
  return (
    <>
      <PageHero eyebrow="Businesses we serve" title="Built for appointment-based beauty and wellness" intro="Whether your clients book weeks ahead or walk in off the street, SnipForce adapts to how your business actually runs." />
      <section className="sf-container grid gap-4 py-16 sm:grid-cols-2 lg:grid-cols-3">
        {INDUSTRIES.map((i) => (
          <Link key={i.slug} href={`/industries/${i.slug}`} className="group rounded-xl border border-sf-line p-6 hover:border-sf-blue">
            <h2 className="font-display text-xl font-bold text-sf-ink">{i.name}</h2>
            <p className="mt-2 text-[15px] leading-6 text-sf-muted">{i.intro}</p>
            <span className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-sf-blue">SnipForce for {i.name.toLowerCase()} <ArrowRight className="h-4 w-4" /></span>
          </Link>
        ))}
      </section>
      <CtaBand />
    </>
  )
}

import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight } from 'lucide-react'
import { FEATURES, INDUSTRIES } from '@/lib/marketing/content'
import { ProductPreview } from '@/components/marketing/ProductPreview'
import { CtaBand, PrimaryCta, SecondaryCta } from '@/components/marketing/Blocks'

export function generateStaticParams() {
  return INDUSTRIES.map((i) => ({ slug: i.slug }))
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const i = INDUSTRIES.find((x) => x.slug === slug)
  if (!i) return {}
  return { title: `Software for ${i.name.toLowerCase()}`, description: i.intro, alternates: { canonical: `/industries/${i.slug}` } }
}

export default async function IndustryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const ind = INDUSTRIES.find((x) => x.slug === slug)
  if (!ind) notFound()
  const feats = ind.features.map((s) => FEATURES.find((f) => f.slug === s)!).filter(Boolean)

  return (
    <>
      <section className="border-b border-sf-line bg-gradient-to-b from-sf-soft to-white">
        <div className="sf-container grid items-center gap-12 py-16 lg:grid-cols-2 lg:py-20">
          <div>
            <nav aria-label="Breadcrumb" className="text-sm text-sf-muted"><Link href="/industries" className="hover:text-sf-ink">Businesses</Link> <span aria-hidden>/</span> {ind.name}</nav>
            <p className="sf-eyebrow mt-6">SnipForce for {ind.name.toLowerCase()}</p>
            <h1 className="mt-3 font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">{ind.title}</h1>
            <p className="mt-5 text-lg leading-8 text-sf-muted">{ind.intro}</p>
            <div className="mt-8 flex flex-wrap gap-3"><PrimaryCta /><SecondaryCta /></div>
          </div>
          <ProductPreview kind={feats[0]?.preview ?? 'calendar'} />
        </div>
      </section>
      <section className="sf-container grid gap-10 py-20 md:grid-cols-3">
        {ind.points.map((p) => (
          <div key={p.title}>
            <h2 className="font-display text-xl font-bold text-sf-ink">{p.title}</h2>
            <p className="mt-3 text-[15px] leading-7 text-sf-muted">{p.body}</p>
          </div>
        ))}
      </section>
      <section className="border-t border-sf-line bg-sf-soft">
        <div className="sf-container py-16">
          <h2 className="font-display text-2xl font-bold text-sf-ink">Features {ind.name.toLowerCase()} use most</h2>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {feats.map((f) => (
              <Link key={f.slug} href={`/features/${f.slug}`} className="rounded-xl border border-sf-line bg-white p-6 hover:border-sf-blue">
                <p className="font-display text-lg font-bold text-sf-ink">{f.nav}</p>
                <p className="mt-1 text-[15px] text-sf-muted">{f.navBlurb}</p>
                <span className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-sf-blue">Learn more <ArrowRight className="h-4 w-4" /></span>
              </Link>
            ))}
          </div>
        </div>
      </section>
      <CtaBand />
    </>
  )
}

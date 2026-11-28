import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowRight } from 'lucide-react'
import { FEATURES } from '@/lib/marketing/content'
import { ProductPreview } from '@/components/marketing/ProductPreview'
import { CheckList, CtaBand, PrimaryCta, SecondaryCta } from '@/components/marketing/Blocks'

export function generateStaticParams() {
  return FEATURES.map((f) => ({ slug: f.slug }))
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const f = FEATURES.find((x) => x.slug === slug)
  if (!f) return {}
  return { title: `${f.nav} for salons & spas`, description: f.intro, alternates: { canonical: `/features/${f.slug}` } }
}

export default async function FeaturePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const f = FEATURES.find((x) => x.slug === slug)
  if (!f) notFound()
  const related = f.related.map((r) => FEATURES.find((x) => x.slug === r)).filter(Boolean)

  return (
    <>
      <section className="border-b border-sf-line bg-gradient-to-b from-sf-soft to-white">
        <div className="sf-container grid items-center gap-12 py-16 lg:grid-cols-2 lg:py-20">
          <div>
            <nav aria-label="Breadcrumb" className="text-sm text-sf-muted"><Link href="/product" className="hover:text-sf-ink">Product</Link> <span aria-hidden>/</span> {f.nav}</nav>
            <p className="sf-eyebrow mt-6">{f.eyebrow}</p>
            <h1 className="mt-3 font-display text-4xl font-extrabold tracking-tight text-sf-ink sm:text-5xl">{f.title}</h1>
            <p className="mt-5 text-lg leading-8 text-sf-muted">{f.intro}</p>
            <div className="mt-8 flex flex-wrap gap-3"><PrimaryCta /><SecondaryCta /></div>
          </div>
          <ProductPreview kind={f.preview} />
        </div>
      </section>

      <section className="sf-container py-20">
        <div className="grid gap-12 md:grid-cols-3">
          {f.sections.map((s) => (
            <div key={s.title}>
              <h2 className="font-display text-xl font-bold text-sf-ink">{s.title}</h2>
              <p className="mt-3 text-[15px] leading-7 text-sf-muted">{s.body}</p>
              <CheckList items={s.points} className="mt-5" />
            </div>
          ))}
        </div>
      </section>

      <section className="border-t border-sf-line bg-sf-soft">
        <div className="sf-container py-16">
          <h2 className="font-display text-2xl font-bold text-sf-ink">Works hand in hand with</h2>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {related.map((r) => (
              <Link key={r!.slug} href={`/features/${r!.slug}`} className="group rounded-xl border border-sf-line bg-white p-6 hover:border-sf-blue">
                <p className="font-display text-lg font-bold text-sf-ink">{r!.nav}</p>
                <p className="mt-1 text-[15px] text-sf-muted">{r!.navBlurb}</p>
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

import type { Metadata, Viewport } from 'next'
import { cleanSlug } from '@/lib/client-app/core'
import { appBrand, appData } from '@/lib/client-app/server'
import { pushConfig } from '@/lib/client-app/webpush'
import { clientPage } from '@/lib/client-lang'
import { followMovedLink } from '@/lib/booking-links'
import { ClientWords } from '@/components/ClientWords'
import ClientApp from './ClientApp'
import SignIn from './SignIn'

export const dynamic = 'force-dynamic'
export const viewport: Viewport = { themeColor: '#f4f4f6', viewportFit: 'cover' }

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const brand = await appBrand(cleanSlug((await params).slug))
  if (!brand) return { title: { absolute: 'App unavailable' }, robots: { index: false, follow: false } }
  const base = `/my/${brand.slug}`
  return {
    title: { absolute: brand.name }, robots: { index: false, follow: false }, manifest: `${base}/manifest.webmanifest`,
    appleWebApp: { capable: true, title: brand.name.slice(0, 30), statusBarStyle: 'default' }, icons: { icon: `${base}/icon/192`, apple: `${base}/icon/180` },
  }
}

export default async function MyPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string }> }) {
  const slug = cleanSlug((await params).slug)
  const [brand, { lang, words, L }] = await Promise.all([appBrand(slug), clientPage((await searchParams).lang)])
  if (!slug || !brand) {
    if (slug) await followMovedLink(slug, (s) => `/my/${s}`)
    const { t, dir } = L
    return (
      <main dir={dir} lang={lang} className="flex min-h-screen items-center justify-center bg-[#f4f4f6] px-4">
        <div className="max-w-sm rounded-xl bg-white p-8 text-center ring-1 ring-[#e4e4ea]">
          <h1 className="text-lg font-semibold text-[#16152b]">{t('This app isn’t available')}</h1>
          <p className="mt-2 text-sm text-[#5c5b73]">{t('Please ask the salon for the right link.')}</p>
        </div>
      </main>
    )
  }
  const data = await appData(brand.slug)
  return <ClientWords lang={lang} words={words}>{data ? <ClientApp key={data.me.id} slug={brand.slug} data={data} pushKey={pushConfig()?.publicKey ?? null} /> : <SignIn brand={brand} />}</ClientWords>
}

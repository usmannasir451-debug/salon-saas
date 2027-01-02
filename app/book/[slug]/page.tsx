import type { Metadata } from 'next'
import { cache } from 'react'
import Link from 'next/link'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { BookingPageData } from '@/lib/booking'
import type { DepositInfo } from '@/lib/deposits'
import { clientPage } from '@/lib/client-lang'
import { ClientWords } from '@/components/ClientWords'
import { cleanSlug } from '@/lib/client-app/core'
import { appBrand, appMe } from '@/lib/client-app/server'
import { resolveSite } from '@/lib/booking-site'
import { followMovedLink } from '@/lib/booking-links'
import { siteUrl } from '@/lib/site'
import BookingSite from './BookingSite'
import '../booking-site.css'
import '../site-fonts.css'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string; location?: string; services?: string; staff?: string }> }

const numbers = (d: DepositInfo): DepositInfo => ({ ...d, value: Number(d.value), max: Number(d.max), minimum: Number(d.minimum) })

const load = cache(async (slug: string): Promise<BookingPageData | null> => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return null
  const sb = createSbClient(url, key, { auth: { persistSession: false } })
  const { data, error } = await sb.rpc('booking_page', { p_slug: slug })
  if (error) {
    console.error('[book] booking_page', error.message)
    return null
  }
  const page = (data as BookingPageData | null) ?? null
  if (page) {
    // missing before the 31 Dec database update: just no note
    const [{ data: tax }, { data: ask }, { data: texts }, { data: deposit }] = await Promise.all([sb.rpc('booking_tax_note', { p_slug: slug }), sb.rpc('booking_marketing_ask', { p_slug: slug }), sb.rpc('booking_texts_on', { p_slug: slug }), sb.rpc('booking_deposit_info', { p_slug: slug })])
    page.deposit = deposit ? numbers(deposit as DepositInfo) : null
    page.business.ask_marketing = ask === true
    page.business.texts = texts === 'sms' || texts === 'whatsapp' ? texts : null
    page.business.tax_note = (tax as { label?: string } | null)?.label ?? null
  }
  return page
})

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { slug } = await params
  const [data, { lang, L: { t } }] = await Promise.all([load(slug), clientPage((await searchParams).lang)])
  if (!data) return { title: t('Online booking isn’t available'), robots: { index: false } }
  const site = resolveSite(data.site?.config ?? null, data.business)
  const own = data.site?.config ?? {}
  // what the salon wrote is shown as written; the standard texts are in the visitor's language
  const title = own.seo?.title || lang === 'en' ? site.seo.title : t('Book at {salon}', { salon: site.content.name })
  const description = own.seo?.description || own.content?.tagline ? site.seo.description : t('Book an appointment at {salon} online in a few taps.', { salon: site.content.name })
  const url = `${siteUrl()}/book/${data.site?.slug ?? slug}`
  const image = site.content.hero ?? site.content.gallery[0]?.url ?? site.content.logo ?? undefined
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: 'website', url, title, description, siteName: site.content.name, images: image ? [image] : undefined },
    twitter: { card: image ? 'summary_large_image' : 'summary', title, description, images: image ? [image] : undefined },
    other: { 'theme-color': site.colors.primary },
  }
}

export default async function BookPage({ params, searchParams }: Props) {
  const { slug } = await params
  const query = await searchParams
  const { lang: asked, location, services, staff } = query
  const [data, { lang, words, L }, app] = await Promise.all([load(slug), clientPage(asked), appBrand(cleanSlug(slug))])
  // signed in to the salon's app on this phone: no need to type their details again
  const me = app ? await appMe(app.slug) : null
  const { t, dir } = L

  if (!data) {
    await followMovedLink(slug, (s) => `/book/${s}`, query)
    return (
      <main dir={dir} lang={lang} className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-gray-900">{t('Online booking isn’t available')}</h1>
          <p className="mt-2 text-sm text-gray-500">{t('This booking link is incorrect or the business has paused online bookings. Please contact them directly.')}</p>
          <Link href="/" className="mt-6 inline-block text-xs text-gray-400 hover:text-gray-600">{t('Powered by SnipForce')}</Link>
        </div>
      </main>
    )
  }

  const site = resolveSite(data.site?.config ?? null, data.business)
  const url = `${siteUrl()}/book/${data.site?.slug ?? slug}`
  // Structured data so search engines understand the business (name, address, hours, booking link)
  const dayCodes = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BeautySalon',
    name: site.content.name,
    url,
    description: site.seo.description,
    image: site.content.hero ?? site.content.logo ?? undefined,
    logo: site.content.logo ?? undefined,
    telephone: site.contact.phone ?? undefined,
    email: site.contact.email ?? undefined,
    address: site.contact.address ? { '@type': 'PostalAddress', streetAddress: site.contact.address } : undefined,
    openingHours: data.hours.filter((h) => !h.branch_id).map((h) => `${dayCodes[h.weekday]} ${h.opens}-${h.closes}`),
    sameAs: (['instagram', 'facebook', 'tiktok', 'youtube', 'website'] as const).map((k) => site.contact[k]).filter(Boolean),
    potentialAction: { '@type': 'ReserveAction', target: `${url}#book`, name: 'Book an appointment' },
  }

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      <ClientWords lang={lang} words={words}>
        <BookingSite slug={slug} data={data} site={site} initialBranchId={typeof location === 'string' ? location : null}
          app={!!app} me={me} again={typeof services === 'string' ? { serviceIds: services.split(',').slice(0, 10), staffId: typeof staff === 'string' ? staff : null } : null} />
      </ClientWords>
    </>
  )
}

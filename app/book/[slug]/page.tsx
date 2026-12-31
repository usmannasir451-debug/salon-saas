import type { Metadata } from 'next'
import { cache } from 'react'
import Link from 'next/link'
import { permanentRedirect } from 'next/navigation'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { BookingPageData } from '@/lib/booking'
import { resolveSite } from '@/lib/booking-site'
import { siteUrl } from '@/lib/site'
import BookingSite from './BookingSite'
import '../booking-site.css'
import '../site-fonts.css'

export const dynamic = 'force-dynamic'

const client = () => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  return url && key ? createSbClient(url, key, { auth: { persistSession: false } }) : null
}

const load = cache(async (slug: string): Promise<BookingPageData | null> => {
  const sb = client()
  if (!sb) return null
  const { data, error } = await sb.rpc('booking_page', { p_slug: slug })
  if (error) {
    console.error('[book] booking_page', error.message)
    return null
  }
  return (data as BookingPageData | null) ?? null
})

/** An old link name (the salon changed it) → its current one. */
const redirectFor = cache(async (slug: string): Promise<string | null> => {
  const sb = client()
  if (!sb) return null
  const { data, error } = await sb.rpc('booking_slug_redirect', { p_slug: slug })
  return error ? null : ((data as string | null) ?? null)
})

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const data = await load(slug)
  if (!data) return { title: 'Booking unavailable', robots: { index: false } }
  const site = resolveSite(data.site?.config ?? null, data.business)
  const url = `${siteUrl()}/book/${data.site?.slug ?? slug}`
  const image = site.content.hero ?? site.content.gallery[0]?.url ?? site.content.logo ?? undefined
  return {
    title: { absolute: site.seo.title },
    description: site.seo.description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: { type: 'website', url, title: site.seo.title, description: site.seo.description, siteName: site.content.name, images: image ? [image] : undefined },
    twitter: { card: image ? 'summary_large_image' : 'summary', title: site.seo.title, description: site.seo.description, images: image ? [image] : undefined },
    other: { 'theme-color': site.colors.primary },
  }
}

export default async function BookPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const data = await load(slug)

  if (!data) {
    const moved = await redirectFor(slug)
    if (moved && moved !== slug) permanentRedirect(`/book/${moved}`)
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-gray-900">Online booking isn’t available</h1>
          <p className="mt-2 text-sm text-gray-500">This booking link is incorrect or the business has paused online bookings. Please contact them directly.</p>
          <Link href="/" className="mt-6 inline-block text-xs text-gray-400 hover:text-gray-600">Powered by SnipForce</Link>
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
      <BookingSite slug={slug} data={data} site={site} />
    </>
  )
}

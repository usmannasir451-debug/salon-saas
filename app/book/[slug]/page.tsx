import type { Metadata } from 'next'
import { cache } from 'react'
import Link from 'next/link'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { BookingPageData } from '@/lib/booking'
import BookingFlow from './BookingFlow'

export const dynamic = 'force-dynamic'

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
    const [{ data: tax }, { data: ask }] = await Promise.all([sb.rpc('booking_tax_note', { p_slug: slug }), sb.rpc('booking_marketing_ask', { p_slug: slug })])
    page.business.ask_marketing = ask === true
    page.business.tax_note = (tax as { label?: string } | null)?.label ?? null
  }
  return page
})

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const data = await load(slug)
  if (!data) return { title: 'Booking unavailable', robots: { index: false } }
  return {
    title: { absolute: `Book at ${data.business.name}` },
    description: `Book an appointment at ${data.business.name} online in a few taps.`,
    openGraph: { title: `Book at ${data.business.name}`, images: data.business.logo ? [data.business.logo] : undefined },
  }
}

export default async function BookPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const data = await load(slug)

  if (!data) {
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

  if (data.services.length === 0 || data.staff.length === 0) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-gray-900">{data.business.name}</h1>
          <p className="mt-2 text-sm text-gray-500">Online booking is being set up. Please check back soon{data.business.phone ? <> or call <a className="underline" href={`tel:${data.business.phone}`}>{data.business.phone}</a></> : ''}.</p>
        </div>
      </main>
    )
  }

  return <BookingFlow slug={slug} data={data} />
}

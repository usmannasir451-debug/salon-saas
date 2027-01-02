import type { Metadata } from 'next'
import { cache } from 'react'
import Link from 'next/link'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { CheckinPageData } from '@/lib/queue'
import { followMovedLink } from '@/lib/booking-links'
import CheckinFlow from './CheckinFlow'
import '../../booking-site.css'
import '../../site-fonts.css'

export const dynamic = 'force-dynamic'

// Walk-in check-in and booking for one location: /book/<salon>/<location>  (kiosk: ?kiosk=1)
const load = cache(async (slug: string, branch: string): Promise<CheckinPageData | null> => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return null
  const sb = createSbClient(url, key, { auth: { persistSession: false } })
  const { data, error } = await sb.rpc('checkin_page', { p_slug: slug, p_branch: branch })
  if (error) {
    console.error('[checkin] checkin_page', error.message)
    return null
  }
  const page = (data as CheckinPageData | null) ?? null
  if (page) {
    const { data: tax } = await sb.rpc('booking_tax_note', { p_slug: slug })
    page.business.tax_note = (tax as { label?: string } | null)?.label ?? null
  }
  return page
})

type Params = { params: Promise<{ slug: string; branch: string }>; searchParams: Promise<{ kiosk?: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug, branch } = await params
  const data = await load(slug, branch)
  if (!data) return { title: 'Page unavailable', robots: { index: false } }
  const where = data.branch?.name ? `${data.business.name} ${data.branch.name}` : data.business.name
  return {
    title: { absolute: `Check in at ${where}` },
    description: `Join the walk-in queue or book a time at ${where}.`,
    robots: { index: false },
  }
}

export default async function CheckinPage({ params, searchParams }: Params) {
  const { slug, branch } = await params
  const query = await searchParams, { kiosk } = query
  const data = await load(slug, branch)

  if (!data) {
    await followMovedLink(slug, (s) => `/book/${s}/${encodeURIComponent(branch)}`, query)
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-gray-900">This page isn’t available</h1>
          <p className="mt-2 text-sm text-gray-500">The link is incorrect or the business has paused its booking page. Please ask at reception.</p>
          <Link href="/" className="mt-6 inline-block text-xs text-gray-400 hover:text-gray-600">Powered by SnipForce</Link>
        </div>
      </main>
    )
  }

  return <CheckinFlow slug={slug} branchSlug={data.branch?.slug ?? 'main'} data={data} kiosk={kiosk === '1'} />
}

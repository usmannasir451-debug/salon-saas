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
import BookingFlow from './BookingFlow'

export const dynamic = 'force-dynamic'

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

export async function generateMetadata({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string }> }): Promise<Metadata> {
  const { slug } = await params
  const [data, { L: { t } }] = await Promise.all([load(slug), clientPage((await searchParams).lang)])
  if (!data) return { title: t('Online booking isn’t available'), robots: { index: false } }
  const title = t('Book at {salon}', { salon: data.business.name })
  return {
    title: { absolute: title },
    description: t('Book an appointment at {salon} online in a few taps.', { salon: data.business.name }),
    openGraph: { title, images: data.business.logo ? [data.business.logo] : undefined },
  }
}

export default async function BookPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string; location?: string; services?: string; staff?: string }> }) {
  const { slug } = await params
  const { lang: asked, location, services, staff } = await searchParams
  const [data, { lang, words, L }, app] = await Promise.all([load(slug), clientPage(asked), appBrand(cleanSlug(slug))])
  // signed in to the salon's app on this phone: no need to type their details again
  const me = app ? await appMe(app.slug) : null
  const { t, dir } = L

  if (!data) {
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

  if (data.services.length === 0 || data.staff.length === 0) {
    return (
      <main dir={dir} lang={lang} className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-gray-900">{data.business.name}</h1>
          <p className="mt-2 text-sm text-gray-500">{t('Online booking is being set up. Please check back soon.')}{data.business.phone && <> <a dir="ltr" className="underline" href={`tel:${data.business.phone}`}>{data.business.phone}</a></>}</p>
        </div>
      </main>
    )
  }

  return <ClientWords lang={lang} words={words}><BookingFlow slug={slug} data={data} canSwitch initialBranchId={typeof location === 'string' ? location : null}
    app={!!app} me={me} again={typeof services === 'string' ? { serviceIds: services.split(',').slice(0, 10), staffId: typeof staff === 'string' ? staff : null } : null} /></ClientWords>
}

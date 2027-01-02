import type { Metadata } from 'next'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { clientPage } from '@/lib/client-lang'
import { ClientWords } from '@/components/ClientWords'
import { cleanSlug } from '@/lib/client-app/core'
import { appBrand } from '@/lib/client-app/server'
import type { BookingPayment } from '@/lib/deposits'
import { createAdminClient } from '@/lib/supabase/admin'
import { paymentsConfigured } from '@/lib/stripe/api'
import { settle } from '@/lib/stripe/payments'
import ManageBooking, { type BookingForm, type ManageData } from './ManageBooking'

export const dynamic = 'force-dynamic'
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string }> }): Promise<Metadata> {
  const { L: { t } } = await clientPage((await searchParams).lang)
  return { title: { absolute: t('Your appointment') }, robots: { index: false, follow: false } }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function MyBookingPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ lang?: string; paid?: string }> }) {
  const { token } = await params
  const { lang: asked, paid } = await searchParams
  const { lang, words, L } = await clientPage(asked)
  let data: ManageData | null = null
  let forms: BookingForm[] = []
  let payment: BookingPayment | null = null
  if (uuid.test(token) && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    const sb = createSbClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
    // back from Stripe's page: ask Stripe itself, instead of waiting for its message (or believing the address bar)
    payment = ((await sb.rpc('booking_payment', { p_token: token })).data as BookingPayment | null) ?? null
    if (payment?.status === 'waiting' && paymentsConfigured()) {
      try {
        const admin = createAdminClient()
        const { data: a } = await admin.from('appointments').select('id').eq('manage_token', token).maybeSingle()
        const { data: o } = await admin.from('online_payments').select('id').eq('appointment_id', a?.id ?? '').eq('status', 'waiting').maybeSingle()
        if (o && (await settle(admin, o.id)) !== 'waiting') payment = ((await sb.rpc('booking_payment', { p_token: token })).data as BookingPayment | null) ?? null
      } catch (e) { console.error('[my-booking] payment', e instanceof Error ? e.message : e) }
    }
    const { data: d, error } = await sb.rpc('manage_booking', { p_token: token })
    if (error) console.error('[my-booking]', error.message)
    data = (d as ManageData | null) ?? null
    if (data) forms = ((await sb.rpc('manage_booking_forms', { p_token: token })).data as BookingForm[] | null) ?? []
  }
  if (!data) {
    const { t, dir } = L
    return (
      <main dir={dir} lang={lang} className="flex min-h-screen items-center justify-center bg-[#f7f7fa] px-4">
        <div className="max-w-sm rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-gray-200">
          <p className="text-lg font-semibold text-gray-900">{t('This link isn’t valid')}</p>
          <p className="mt-2 text-sm text-gray-500">{t('Please use the link in your latest email from the salon, or contact them directly.')}</p>
        </div>
      </main>
    )
  }
  const app = data.business.slug ? await appBrand(cleanSlug(data.business.slug)) : null
  return <ClientWords lang={lang} words={words}><ManageBooking token={token} initial={data} forms={forms} payment={payment} justPaid={paid === '1'} appSlug={app?.slug ?? null} /></ClientWords>
}

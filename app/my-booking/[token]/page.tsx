import type { Metadata } from 'next'
import { createClient as createSbClient } from '@supabase/supabase-js'
import ManageBooking, { type BookingForm, type ManageData } from './ManageBooking'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: { absolute: 'Your appointment' }, robots: { index: false, follow: false } }

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function MyBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  let data: ManageData | null = null
  let forms: BookingForm[] = []
  if (uuid.test(token) && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    const sb = createSbClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
    const { data: d, error } = await sb.rpc('manage_booking', { p_token: token })
    if (error) console.error('[my-booking]', error.message)
    data = (d as ManageData | null) ?? null
    if (data) forms = ((await sb.rpc('manage_booking_forms', { p_token: token })).data as BookingForm[] | null) ?? []
  }
  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f7f7fa] px-4">
        <div className="max-w-sm rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-gray-200">
          <p className="text-lg font-semibold text-gray-900">This link isn’t valid</p>
          <p className="mt-2 text-sm text-gray-500">Please use the link in your latest email from the salon, or contact them directly.</p>
        </div>
      </main>
    )
  }
  return <ManageBooking token={token} initial={data} forms={forms} />
}

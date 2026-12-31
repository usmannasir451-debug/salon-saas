import type { Metadata } from 'next'
import { createAdminClient } from '@/lib/supabase/admin'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: { absolute: 'Email preferences' }, robots: { index: false } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Where a client stops a salon's marketing emails. Opening it changes nothing; the button does. */
export default async function UnsubscribeOffersPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params
  const { done } = await searchParams
  let salon: string | null = null
  if (UUID.test(token)) {
    const { data, error } = await createAdminClient().rpc('campaign_unsubscribe', { p_token: token, p_do: false })
    if (error) console.error('[unsubscribe/offers]', error.message)
    salon = (data as string | null) ?? null
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f7f7fa] p-6">
      <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center ring-1 ring-gray-200">
        {!salon ? <p className="text-sm text-gray-600">This link isn’t valid.</p> : done ? (
          <>
            <h1 className="text-xl font-bold text-gray-900">You’re unsubscribed</h1>
            <p className="mt-2 text-sm text-gray-600">{salon} won’t send you offers or news by email any more. You’ll still get emails about your own appointments.</p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold text-gray-900">Stop offers and news from {salon}?</h1>
            <p className="mt-2 text-sm text-gray-600">You’ll still get emails about your own appointments.</p>
            <form method="post" action={`/api/campaigns/unsubscribe?t=${token}&page=1`} className="mt-6">
              <button type="submit" className="inline-flex h-11 items-center rounded-lg bg-[#1f1d4f] px-5 text-sm font-semibold text-white hover:bg-[#2b2867]">Unsubscribe</button>
            </form>
          </>
        )}
      </div>
    </main>
  )
}

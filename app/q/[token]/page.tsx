import type { Metadata } from 'next'
import Link from 'next/link'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { TrackData } from '@/lib/queue'
import TrackView from './TrackView'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Your place in the queue', robots: { index: false, follow: false } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The customer's own live ticket. The link is the key: it shows only this ticket.
export default async function TrackPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  let data: TrackData | null = null
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (UUID.test(token) && url && key) {
    const sb = createSbClient(url, key, { auth: { persistSession: false } })
    const { data: d, error } = await sb.rpc('queue_track', { p_token: token })
    if (error) console.error('[q] queue_track', error.message)
    data = (d as TrackData | null) ?? null
  }
  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-gray-900">Ticket not found</h1>
          <p className="mt-2 text-sm text-gray-500">This queue link is incorrect. Please check the link you were given or ask at reception.</p>
          <Link href="/" className="mt-6 inline-block text-xs text-gray-400 hover:text-gray-600">Powered by SnipForce</Link>
        </div>
      </main>
    )
  }
  return <TrackView token={token} initial={data} />
}

import type { Metadata } from 'next'
import Link from 'next/link'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { DisplayData } from '@/lib/queue'
import DisplayView from './DisplayView'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Queue', robots: { index: false, follow: false } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// The salon's TV screen for one location. The secret link is the key; it shows no phone numbers or full names.
export default async function DisplayPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  let data: DisplayData | null = null
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (UUID.test(token) && url && key) {
    const sb = createSbClient(url, key, { auth: { persistSession: false } })
    const { data: d, error } = await sb.rpc('queue_display', { p_token: token })
    if (error) console.error('[display] queue_display', error.message)
    data = (d as DisplayData | null) ?? null
  }
  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#12112b] px-4 text-white">
        <div className="max-w-md text-center">
          <h1 className="text-2xl font-bold">This screen link isn’t working</h1>
          <p className="mt-2 text-white/70">It may have been replaced. Open Queue → Check-in settings on SnipForce and use the current TV screen link.</p>
          <Link href="/" className="mt-6 inline-block text-xs text-white/40">Powered by SnipForce</Link>
        </div>
      </main>
    )
  }
  return <DisplayView token={token} initial={data} />
}

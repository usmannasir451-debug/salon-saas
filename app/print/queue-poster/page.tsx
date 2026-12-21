import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import type { PosterData, PosterSize } from '@/lib/queue'
import PosterSheet from './PosterSheet'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Printable "scan to join the queue" poster: /print/queue-poster?branch=<id>&size=a4|a5|a6 */
export default async function QueuePosterPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const branch = q.branch && UUID.test(q.branch) ? q.branch : null
  const size: PosterSize = q.size === 'a5' || q.size === 'a6' ? q.size : 'a4'
  const { data, error } = await sb.rpc('queue_poster', { p_branch: branch })
  if (error || !data) {
    return <p style={{ padding: 24, fontFamily: 'sans-serif' }}>{error?.message.includes('does not exist') ? 'Posters need the 26 Dec database update (20261226_queue_d.sql).' : 'You don’t have access to this location’s queue.'}</p>
  }
  return <PosterSheet data={data as PosterData} size={size} branchId={branch} />
}

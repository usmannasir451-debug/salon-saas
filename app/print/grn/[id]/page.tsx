import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { PrintDocSheet } from '@/components/inventory/PrintDocSheet'
import type { GRNDoc } from '@/lib/purchase-orders'

export const dynamic = 'force-dynamic'

/** Printable goods received note for the team: /print/grn/<purchase id>?auto=1 */
export default async function PrintGRNPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params
  const q = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const { data } = /^[0-9a-f-]{36}$/i.test(id) ? await sb.rpc('grn_document', { p_purchase: id }) : { data: null }
  if (!data) return <p style={{ padding: 24, fontFamily: 'sans-serif' }}>This delivery note wasn’t found.</p>
  return <PrintDocSheet doc={data as GRNDoc} auto={q.auto === '1'} showStatus={false} />
}

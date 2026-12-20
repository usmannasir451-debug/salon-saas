import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { PrintDocSheet } from '@/components/inventory/PrintDocSheet'
import type { PODoc } from '@/lib/purchase-orders'

export const dynamic = 'force-dynamic'

/** Printable purchase order for the team (drafts too): /print/po/<id>?auto=1 */
export default async function PrintPOPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params
  const q = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const { data } = /^[0-9a-f-]{36}$/i.test(id) ? await sb.rpc('po_document', { p_po: id }) : { data: null }
  if (!data) return <p style={{ padding: 24, fontFamily: 'sans-serif' }}>This order wasn’t found.</p>
  return <PrintDocSheet doc={data as PODoc} auto={q.auto === '1'} showStatus={false} />
}

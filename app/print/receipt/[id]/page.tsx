import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { resolveReceiptSettings, type Paper, type Receipt } from '@/lib/receipt'
import { PrintSheet } from '@/components/receipt/PrintSheet'

export const dynamic = 'force-dynamic'

/** A receipt on its own page, sized for the printer: /print/receipt/<transaction>?paper=58|80|a4&auto=1&copies=n&dup=1 (a reprint) */
export default async function PrintReceiptPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params
  const q = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const { data, error } = await sb.rpc('receipt_data', { p_tx: id })
  if (error || !data) return <p style={{ padding: 24, fontFamily: 'sans-serif' }}>This receipt wasn’t found.</p>
  const r = data as Receipt
  const s = resolveReceiptSettings(r.settings)
  const paper = (q.paper === '58' || q.paper === '80' || q.paper === 'a4' ? q.paper : s.paper) as Paper
  const copies = Math.min(Math.max(Number(q.copies) || 1, 1), 3)
  return <PrintSheet receipt={r} paper={paper} copies={copies} auto={q.auto === '1'} showLogo={s.show_logo} duplicate={q.dup === '1'} />
}

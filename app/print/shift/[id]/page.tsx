import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { ShiftPrintSheet } from '@/components/shifts/ShiftPrintSheet'
import type { ShiftSummary } from '@/lib/shifts'

export const dynamic = 'force-dynamic'

/** A shift report sized for the printer: /print/shift/<id>?paper=80|58|a4&auto=1 */
export default async function PrintShiftPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params
  const q = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const { data, error } = await sb.rpc('shift_report', { p_shift: id })
  if (error || !data) return <p style={{ padding: 24, fontFamily: 'sans-serif' }}>This shift report wasn’t found.</p>
  const paper = q.paper === '58' || q.paper === '80' ? q.paper : 'a4'
  return <ShiftPrintSheet s={data as ShiftSummary} paper={paper} auto={q.auto === '1'} />
}

import type { Metadata } from 'next'
import { createClient } from '@supabase/supabase-js'
import { PrintDocSheet } from '@/components/inventory/PrintDocSheet'
import type { GRNDoc } from '@/lib/purchase-orders'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Goods received note', robots: { index: false, follow: false } }

/** The supplier's copy of a goods received note, opened from the private link sent by email or WhatsApp. */
export default async function PublicGRNPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const ok = /^[0-9a-f-]{36}$/i.test(token)
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { data } = ok ? await sb.rpc('public_grn_document', { p_token: token }) : { data: null }
  if (!data) return <main className="flex min-h-screen items-center justify-center bg-[#f4f4f6] p-6 text-center text-sm text-[#45445a]">This link isn’t valid. Please ask the salon to send it again.</main>
  return <PrintDocSheet doc={data as GRNDoc} />
}

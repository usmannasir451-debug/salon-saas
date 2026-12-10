import type { Metadata } from 'next'
import { createClient } from '@supabase/supabase-js'
import { ReceiptView } from '@/components/receipt/ReceiptView'
import type { Receipt } from '@/lib/receipt'
import { PrintButton } from '@/components/receipt/PrintButton'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Your receipt', robots: { index: false, follow: false } }

/** The client's copy of a receipt, opened from the private link sent on WhatsApp. */
export default async function PublicReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const ok = /^[0-9a-f-]{36}$/i.test(token)
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { data } = ok ? await sb.rpc('public_receipt', { p_token: token }) : { data: null }
  if (!data) {
    return <main className="flex min-h-screen items-center justify-center bg-[#f4f4f6] p-6 text-center text-sm text-[#45445a]">This receipt link isn’t valid. Please ask the salon to send it again.</main>
  }
  const r = data as Receipt
  return (
    <main className="min-h-screen bg-[#f4f4f6] px-4 py-8 print:bg-white print:p-0">
      <style>{`@page { size: 80mm auto; margin: 2mm 0; }`}</style>
      <div className="mx-auto w-fit rounded-lg bg-white p-5 ring-1 ring-[#e4e4ea] print:p-0 print:ring-0">
        <ReceiptView r={r} paper="80" showLogo={r.settings?.show_logo !== false} />
      </div>
      <div className="mt-4 flex justify-center print:hidden"><PrintButton /></div>
    </main>
  )
}

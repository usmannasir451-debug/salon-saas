import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { resolveReceiptSettings, type Paper, type Receipt } from '@/lib/receipt'
import { PrintSheet } from '@/components/receipt/PrintSheet'

export const dynamic = 'force-dynamic'

/** Test print with the salon's own header and settings, so the owner can check the printer and paper width. */
export default async function TestPrintPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const { data: ownerId } = await sb.rpc('get_effective_owner_id')
  const { data: p } = await sb.from('profiles').select('salon_name, salon_address, salon_phone, salon_email, salon_logo_url, salon_currency, salon_timezone, receipt_settings')
    .eq('id', (ownerId as string) ?? user.id).single()
  const s = resolveReceiptSettings({ ...((p?.receipt_settings as object) ?? {}), ...(q.footer !== undefined ? { footer: q.footer } : {}), ...(q.logo ? { show_logo: q.logo === '1' } : {}) })
  const r: Receipt = {
    kind: 'sale', invoice_no: 0, created_at: new Date().toISOString(), timezone: p?.salon_timezone ?? 'UTC', currency: p?.salon_currency ?? 'USD',
    salon: { name: p?.salon_name ?? 'Your salon', logo_url: p?.salon_logo_url ?? null, address: p?.salon_address ?? null, phone: p?.salon_phone ?? null, email: p?.salon_email ?? null, branch: null },
    client: { name: 'Test print', phone: null }, staff: 'Printer check',
    lines: [
      { kind: 'service', name: 'Haircut (test line)', qty: 1, unit: 1000, amount: 1000 },
      { kind: 'product', name: 'Shampoo 250 ml (test line)', qty: 2, unit: 750, amount: 1500 },
    ],
    subtotal: 2500, discount: 0, loyalty: 0, tax: 0, tax_pct: 0, total: 2500, tip: 0, gift_card_used: 0, gift_card_code: null, cards_sold: [],
    payments: [{ method: 'cash', type: 'cash', label: 'Cash', amount: 2500 }], amount: 2500, tendered: 3000, change: 500, status: 'paid', refund: null,
    settings: { footer: s.footer ? `${s.footer}\nTest print: nothing was sold.` : 'Test print: nothing was sold.' },
  }
  const paper = (q.paper === '58' || q.paper === '80' || q.paper === 'a4' ? q.paper : s.paper) as Paper
  return <PrintSheet receipt={r} paper={paper} copies={1} auto={q.auto === '1'} showLogo={s.show_logo} />
}

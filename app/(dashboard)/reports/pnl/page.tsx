'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import { ReportFilters, rangeFor, type ReportRange } from '@/components/reports/ReportFilters'
import { Button } from '@/components/ui/button'
import { BarChart2, Download, Info, Loader2, Package, TrendingDown, TrendingUp } from 'lucide-react'

type Pnl = {
  revenue: number
  sales: { services: number; products: number; memberships: number; discounts: number; tax: number; refunds: number; refunded_amount: number; sales: number }
  cogs: { services: number; products_sold: number; salon_use: number; total: number }
  gross_profit: number
  writeoffs: number
  expenses: { category: string; amount: number; n: number }[]
  expenses_total: number
  payroll: number
  net_profit: number
  stock_purchases: number
  stock_value: number
  pending_expenses: number
  basis?: 'usage' | 'purchase'
  stock_purchase_expenses?: number
}

const CATEGORY_LABEL: Record<string, string> = {
  rent: 'Rent', utilities: 'Utilities', salon_materials: 'Salon supplies', marketing: 'Marketing',
  staff_refreshments: 'Staff refreshments', miscellaneous: 'Miscellaneous', maintenance: 'Repairs & maintenance', inventory: 'Stock purchases', stock_received: 'Stock received (no expense recorded)',
}
const catLabel = (c: string) => CATEGORY_LABEL[c] ?? c.replace(/_/g, ' ').replace(/^\w/, (x) => x.toUpperCase())

export default function PnLPage() {
  const { ownerId, isOwner } = useUserContext()
  const { formatAmount } = useCurrency()
  const [range, setRange] = useState<ReportRange>(() => ({ ...rangeFor('month', { from: '', to: '' }), branch: null }))
  const [data, setData] = useState<Pnl | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [salonName, setSalonName] = useState('')
  const [pdf, setPdf] = useState(false)
  const [basis, setBasis] = useState<'usage' | 'purchase' | null>(null)   // null = the salon's saved choice

  const load = useCallback(async () => {
    if (!ownerId) return
    setLoading(true)
    const supabase = createClient()
    const [{ data: d, error: e }, prof] = await Promise.all([
      supabase.rpc('pnl_report', { p_from: range.from, p_to: range.to, p_branch: range.branch, ...(basis ? { p_basis: basis } : {}) }),
      supabase.from('profiles').select('salon_name').eq('id', ownerId).single(),
    ])
    setSalonName(prof.data?.salon_name ?? '')
    if (e) setError(/pnl_report/.test(e.message) ? 'Run the 20261129e database update in Supabase to enable this report.' : e.message)
    else { setError(null); setData(d as Pnl) }
    setLoading(false)
  }, [ownerId, range, basis])

   
  useEffect(() => { void load() }, [load])

  const lines = data ? [
    { section: 'Revenue', rows: [
      { label: 'Services', value: data.sales.services },
      { label: 'Products', value: data.sales.products },
      ...(data.sales.memberships ? [{ label: 'Memberships & packages sold', value: data.sales.memberships }] : []),
    ], total: { label: 'Total revenue', value: data.revenue } },
    ...(data.basis === 'purchase' ? [] : [{ section: 'Cost of products used and sold', rows: [
      { label: 'Used in services', value: -data.cogs.services },
      { label: 'Products sold (cost)', value: -data.cogs.products_sold },
      ...(data.cogs.salon_use ? [{ label: 'Other salon use', value: -data.cogs.salon_use }] : []),
    ], total: { label: 'Gross profit', value: data.gross_profit } }]),
    { section: 'Operating costs', rows: [
      ...data.expenses.map((e) => ({ label: catLabel(e.category), value: -e.amount })),
      ...(data.payroll ? [{ label: 'Payroll', value: -data.payroll }] : []),
      ...(data.writeoffs ? [{ label: 'Stock written off (damaged, count differences)', value: -data.writeoffs }] : []),
    ], total: { label: 'Net profit', value: data.net_profit } },
  ] : []

  function csv() {
    if (!data) return
    const rows = [['Profit & loss', salonName], ['Period', `${range.from} to ${range.to}`], []]
    for (const s of lines) { rows.push([s.section]); s.rows.forEach((r) => rows.push([r.label, r.value.toFixed(2)])); rows.push([s.total.label, s.total.value.toFixed(2)]); rows.push([]) }
    const blob = new Blob([rows.map((r) => r.map((c) => /[",\n]/.test(String(c ?? '')) ? `"${String(c).replace(/"/g, '""')}"` : c ?? '').join(',')).join('\n')], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `profit-and-loss-${range.from}-${range.to}.csv`; a.click()
  }

  async function downloadPdf() {
    if (!data) return
    setPdf(true)
    try {
      const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
      const doc = new jsPDF()
      doc.setFontSize(16); doc.text(`Profit & loss — ${salonName}`, 14, 18)
      doc.setFontSize(10); doc.text(`${range.from} to ${range.to}`, 14, 25)
      let y = 32
      for (const s of lines) {
        autoTable(doc, {
          startY: y, head: [[s.section, '']], body: [...s.rows.map((r) => [r.label, formatAmount(r.value)]), [s.total.label, formatAmount(s.total.value)]],
          headStyles: { fillColor: [60, 53, 145] }, columnStyles: { 1: { halign: 'right' } }, theme: 'striped',
        })
        y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8
      }
      doc.save(`profit-and-loss-${range.from}-${range.to}.pdf`)
    } catch { toast.error('Could not create the PDF') }
    setPdf(false)
  }

  async function chooseBasis(b: 'usage' | 'purchase') {
    setBasis(b)
    if (isOwner) {
      const { error: e } = await createClient().from('profiles').update({ pnl_stock_basis: b }).eq('id', ownerId)
      if (e) toast.error(/pnl_stock_basis/.test(e.message) ? 'Run the 20261130 database update in Supabase to save this choice.' : e.message)
    }
  }
  const activeBasis = data?.basis ?? 'usage'
  const stockBought = data ? Math.max(Number(data.stock_purchases) || 0, Number(data.stock_purchase_expenses) || 0) : 0
  const otherExpenses = data ? data.expenses.filter((e) => e.category !== 'inventory' && e.category !== 'stock_received').reduce((a, e) => a + Number(e.amount), 0) : 0
  const cashOut = otherExpenses + stockBought + (data?.payroll ?? 0)

  const margin = data && data.revenue > 0 ? Math.round((data.net_profit / data.revenue) * 100) : null

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><BarChart2 className="h-5 w-5 text-primary" /> Profit &amp; loss</h1>
          <p className="mt-1 max-w-2xl text-sm text-gray-500">Revenue minus product costs, expenses and payroll.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={csv} disabled={!data} className="gap-1.5"><Download className="size-4" /> CSV</Button>
          <Button variant="outline" size="sm" onClick={downloadPdf} disabled={!data || pdf} className="gap-1.5">{pdf ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} PDF</Button>
        </div>
      </div>

      <ReportFilters value={range} onChange={setRange} />

      {data && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-gray-600">Count stock as a cost</span>
          <div className="inline-flex rounded-lg bg-gray-100 p-0.5 dark:bg-white/5">
            {([['usage', 'When used or sold'], ['purchase', 'When bought']] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => chooseBasis(k)}
                className={`rounded-md px-3 py-1 text-[13px] font-medium ${activeBasis === k ? 'bg-white text-gray-900 shadow-sm dark:bg-white/15' : 'text-gray-500'}`}>{l}{k === 'usage' ? ' (recommended)' : ''}</button>
            ))}
          </div>
          <span className="text-xs text-gray-500">{activeBasis === 'usage' ? 'True profit: stock on the shelf is still worth money.' : 'Simple cash view: everything bought this period is a cost now.'}</span>
        </div>
      )}

      {error && <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</div>}

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="sf-skeleton h-24" />)}</div>
      ) : data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { l: 'Revenue', v: formatAmount(data.revenue), h: `${data.sales.sales} sale${data.sales.sales === 1 ? '' : 's'} · excl. tax`, I: TrendingUp },
              { l: 'Gross profit', v: formatAmount(data.gross_profit), h: data.revenue > 0 ? `${Math.round((data.gross_profit / data.revenue) * 100)}% after product costs` : 'After product costs', I: Package },
              { l: 'Costs', v: formatAmount(data.cogs.total + data.expenses_total + data.payroll + data.writeoffs), h: 'Products, expenses & payroll', I: TrendingDown },
              { l: 'Net profit', v: formatAmount(data.net_profit), h: margin !== null ? `${margin}% margin` : '—', I: BarChart2, strong: true },
            ].map((c) => (
              <div key={c.l} className={`rounded-2xl p-4 shadow-sf-card ring-1 ${c.strong ? (data.net_profit >= 0 ? 'bg-[#1f1d4f] text-white ring-[#1f1d4f]' : 'bg-red-600 text-white ring-red-600') : 'bg-card ring-[#e6e5ef] dark:ring-white/8'}`}>
                <div className="flex items-start justify-between">
                  <p className={`text-[11.5px] font-semibold uppercase tracking-[0.05em] ${c.strong ? 'text-white/70' : 'text-gray-500'}`}>{c.l}</p>
                  <c.I className={`size-4 ${c.strong ? 'text-white/70' : 'text-[#6a5fc9]'}`} />
                </div>
                <p className="mt-1 text-[22px] font-bold tracking-tight tabular-nums">{c.v}</p>
                <p className={`mt-0.5 text-xs ${c.strong ? 'text-white/70' : 'text-gray-500'}`}>{c.h}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              {lines.map((s) => (
                <div key={s.section} className="border-b border-[#efeef5] last:border-0 dark:border-white/8">
                  <p className="bg-[#faf9fd] px-5 py-2.5 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-gray-500 dark:bg-white/3">{s.section}</p>
                  {s.rows.length === 0 && <p className="px-5 py-2.5 text-sm text-gray-400">Nothing recorded</p>}
                  {s.rows.map((r) => (
                    <div key={r.label} className="flex justify-between px-5 py-2 text-sm">
                      <span className="text-gray-700">{r.label}</span>
                      <span className={`tabular-nums ${r.value < 0 ? 'text-gray-700' : 'text-gray-900'}`}>{r.value < 0 ? `−${formatAmount(-r.value)}` : formatAmount(r.value)}</span>
                    </div>
                  ))}
                  <div className={`flex justify-between px-5 py-3 text-sm font-semibold ${s.total.label === 'Net profit' ? 'bg-[#f2f1fc] text-[15px] dark:bg-white/5' : ''}`}>
                    <span className="text-gray-900">{s.total.label}</span>
                    <span className={`tabular-nums ${s.total.value < 0 ? 'text-red-600' : 'text-gray-900'}`}>{s.total.value < 0 ? `−${formatAmount(-s.total.value)}` : formatAmount(s.total.value)}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-4">
              <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <p className="text-sm font-semibold text-gray-900">Money in &amp; out</p>
                <div className="mt-2 space-y-1.5 text-sm">
                  <div className="flex justify-between"><span className="text-gray-600">Sales (excl. tax)</span><span className="tabular-nums">{formatAmount(data.revenue)}</span></div>
                  <div className="flex justify-between"><span className="text-gray-600">Stock bought</span><span className="tabular-nums">−{formatAmount(stockBought)}</span></div>
                  <div className="flex justify-between"><span className="text-gray-600">Other expenses</span><span className="tabular-nums">−{formatAmount(otherExpenses)}</span></div>
                  {data.payroll > 0 && <div className="flex justify-between"><span className="text-gray-600">Payroll</span><span className="tabular-nums">−{formatAmount(data.payroll)}</span></div>}
                  <div className="flex justify-between font-semibold"><span>Left over</span><span className={`tabular-nums ${data.revenue - cashOut < 0 ? 'text-red-600' : ''}`}>{formatAmount(data.revenue - cashOut)}</span></div>
                </div>
                <p className="mt-2 text-[12px] text-gray-500">Roughly what came in and went out this period. It can differ from profit when you stock up or use stock bought earlier.</p>
              </div>
              {Number(data.stock_purchase_expenses) > 0 && data.stock_purchases === 0 && (
                <div className="flex gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  <span>You recorded {formatAmount(Number(data.stock_purchase_expenses))} of stock purchases in Expenses but didn’t receive any stock in Inventory, so product costs can’t be tracked. <Link href="/inventory" className="font-medium underline">Receive stock</Link></span>
                </div>
              )}
              <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <p className="flex items-center gap-1.5 text-sm font-semibold text-gray-900"><Package className="size-4 text-[#6a5fc9]" /> Stock</p>
                <div className="mt-2 space-y-1.5 text-sm">
                  <div className="flex justify-between"><span className="text-gray-600">Bought in this period</span><span className="tabular-nums">{formatAmount(data.stock_purchases)}</span></div>
                  <div className="flex justify-between"><span className="text-gray-600">Used & sold (at cost)</span><span className="tabular-nums">{formatAmount(data.cogs.total)}</span></div>
                  <div className="flex justify-between font-semibold"><span>On the shelf now</span><span className="tabular-nums">{formatAmount(data.stock_value)}</span></div>
                </div>
                <p className="mt-2 text-[12px] text-gray-500">{activeBasis === 'usage'
                  ? <>Stock you buy becomes a cost when it’s used or sold — what’s still on the shelf is an asset, not a loss. Purchases also show in <Link href="/expenses" className="text-primary hover:underline">Expenses</Link> for cash tracking, but aren’t counted twice.</>
                  : <>Everything bought this period is counted as a cost now, and stock used or sold isn’t counted again.</>}</p>
              </div>
              <div className="rounded-2xl bg-card p-4 text-sm shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <p className="font-semibold text-gray-900">Included in revenue</p>
                <div className="mt-2 space-y-1.5">
                  <div className="flex justify-between"><span className="text-gray-600">Discounts given</span><span className="tabular-nums">−{formatAmount(data.sales.discounts)}</span></div>
                  <div className="flex justify-between"><span className="text-gray-600">Tax collected (not revenue)</span><span className="tabular-nums">{formatAmount(data.sales.tax)}</span></div>
                  {data.sales.refunds > 0 && <div className="flex justify-between"><span className="text-gray-600">Refunded ({data.sales.refunds}), excluded</span><span className="tabular-nums">{formatAmount(data.sales.refunded_amount)}</span></div>}
                </div>
              </div>
              {data.pending_expenses > 0 && (
                <div className="flex gap-2 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
                  <Info className="mt-0.5 size-4 shrink-0" />
                  <span>{data.pending_expenses} expense{data.pending_expenses === 1 ? ' is' : 's are'} waiting for approval and not included yet. <Link href="/expenses" className="font-medium underline">Review</Link></span>
                </div>
              )}
              <p className="text-[12px] text-gray-500">See the breakdown by service and product in <Link href="/reports/sales" className="text-primary hover:underline">Sales</Link>.</p>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

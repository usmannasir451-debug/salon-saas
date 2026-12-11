'use client'

import { useEffect, useMemo, useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { daysUntil, expiryLabel, qtyText, stockError } from '@/lib/inventory'
import { download, xlsxBlob } from '@/lib/xlsx'
import { selectCls, type BranchLite } from './shared'

type Row = {
  id: string; name: string; category: string; unit: string; cost_price: number
  opening: number; closing: number; closing_value: number
  received: number; received_value: number; sold: number; sold_cost: number; service: number; service_cost: number
  used: number; used_cost: number; written_off: number; written_off_cost: number; found: number
  transfer_in: number; transfer_out: number; returned: number; returned_value: number
}
type Report = {
  items: Row[]
  expiring: { item: string; unit: string; quantity: number; expiry_date: string; branch_id: string | null; value: number }[]
  purchases: { supplier: string; total: number; n: number }[]
}
type Preset = 'month' | 'last_month' | '30' | 'custom'

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function range(p: Preset): [string, string] {
  const t = new Date()
  if (p === 'month') return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(t)]
  if (p === 'last_month') return [iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), iso(new Date(t.getFullYear(), t.getMonth(), 0))]
  const f = new Date(t); f.setDate(f.getDate() - 29)
  return [iso(f), iso(t)]
}
const num = (v: unknown) => Number(v) || 0

/** Inventory → Reports: stock movement and valuation for a period, at the location the page is showing. */
export default function StockReportTab({ branchId, branches, catLabel, formatAmount }: {
  /** null = all locations the user can see */
  branchId: string | null; branches: BranchLite[]; catLabel: Record<string, string>; formatAmount: (n: number) => string
}) {
  const [preset, setPreset] = useState<Preset>('month')
  const [custom, setCustom] = useState<[string, string]>(() => range('month'))
  const [from, to] = preset === 'custom' ? custom : range(preset)
  const [data, setData] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [activeOnly, setActiveOnly] = useState(true)

  useEffect(() => {
    if (!from || !to || to < from) return
    let live = true
    setLoading(true)
    createClient().rpc('stock_report', { p_from: from, p_to: to, p_branch: branchId || null }).then(({ data: d, error: e }) => {
      if (!live) return
      setLoading(false)
      if (e) { setError(stockError(e.message.includes('stock_report') ? 'Could not find the function public.stock_report' : e.message)); setData(null); return }
      setError('')
      const r = d as Report
      setData({ ...r, items: (r.items ?? []).map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, ['id', 'name', 'category', 'unit'].includes(k) ? v : num(v)])) as Row) })
    })
    return () => { live = false }
  }, [from, to, branchId])

  const rows = useMemo(() => (data?.items ?? []).filter((r) => !activeOnly || r.opening || r.closing || r.received || r.sold || r.service || r.used || r.written_off || r.transfer_in || r.transfer_out || r.returned || r.found), [data, activeOnly])
  const totals = useMemo(() => {
    const t = { value: 0, bought: 0, service: 0, sold: 0, used: 0, written: 0, returned: 0 }
    for (const r of data?.items ?? []) {
      t.value += r.closing_value; t.bought += r.received_value; t.service += r.service_cost; t.sold += r.sold_cost
      t.used += r.used_cost; t.written += r.written_off_cost; t.returned += r.returned_value
    }
    return t
  }, [data])
  const branchName = Object.fromEntries(branches.map((b) => [b.id, b.name]))
  const today = iso(new Date())
  const where = branchId ? branchName[branchId] ?? '' : branches.length > 1 ? 'All locations' : ''

  function exportXlsx() {
    if (!data) return
    const head = ['Product', 'Category', 'Unit', 'Opening', 'Bought', 'Transferred in', 'Found in counts', 'Sold', 'Used in services', 'Used in salon', 'Written off', 'Transferred out', 'Returned to supplier', 'Closing', 'Cost / unit', 'Closing value', 'Cost of sales', 'Cost of services']
    const body = data.items.map((r) => [r.name, catLabel[r.category] ?? r.category, r.unit, r.opening, r.received, r.transfer_in, r.found, r.sold, r.service, r.used, r.written_off, r.transfer_out, r.returned, r.closing, r.cost_price, r.closing_value, r.sold_cost, r.service_cost])
    download(xlsxBlob([head, ...body], 'Stock'), `stock-report-${from}-to-${to}${where ? '-' + where.toLowerCase().replace(/[^a-z0-9]+/g, '-') : ''}.xlsx`)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)} aria-label="Period" className={`${selectCls.replace('w-full ', '')} w-auto min-w-[150px]`}>
          <option value="month">This month</option><option value="last_month">Last month</option><option value="30">Last 30 days</option><option value="custom">Choose dates…</option>
        </select>
        {preset === 'custom' && (
          <>
            <Input type="date" value={custom[0]} max={custom[1]} onChange={(e) => setCustom([e.target.value, custom[1]])} className="w-auto" aria-label="From" />
            <Input type="date" value={custom[1]} min={custom[0]} max={today} onChange={(e) => setCustom([custom[0], e.target.value])} className="w-auto" aria-label="To" />
          </>
        )}
        <span className="text-sm text-gray-500">{from} to {to}{where ? ` · ${where}` : ''}</span>
        <Button variant="outline" size="sm" className="ml-auto gap-1.5" onClick={exportXlsx} disabled={!data}><Download className="size-4" /> Excel</Button>
      </div>

      {error ? <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{error}</p>
        : loading && !data ? <div className="flex justify-center py-16"><Loader2 className="size-5 animate-spin text-gray-400" /></div>
        : data && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {[
                ['Stock value at the end', totals.value, 'At cost'],
                ['Bought', totals.bought, totals.returned ? `${formatAmount(totals.returned)} returned` : 'Purchases received'],
                ['Used in services', totals.service, 'Cost of products used'],
                ['Sold to clients', totals.sold, 'Cost of products sold'],
                ['Written off', totals.written + totals.used, totals.used ? `incl. ${formatAmount(totals.used)} used in salon` : 'Damaged, expired, count losses'],
              ].map(([l, v, h]) => (
                <div key={l as string} className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                  <p className="text-[12px] font-medium text-gray-500">{l}</p>
                  <p className="mt-1 text-xl font-bold tracking-tight text-gray-900 tabular-nums">{formatAmount(Math.round(Number(v) * 100) / 100)}</p>
                  <p className="mt-0.5 text-[12px] text-gray-500">{h}</p>
                </div>
              ))}
            </div>

            <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
                <p className="text-sm font-semibold text-gray-900">Stock movement by product</p>
                <label className="flex items-center gap-2 text-sm text-gray-600"><input type="checkbox" className="size-4" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> Only products with stock or movement</label>
              </div>
              {rows.length === 0 ? <p className="px-6 py-12 text-center text-sm text-gray-500">No stock or movement in this period.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[880px] text-sm">
                    <thead className="border-b border-[#efeef5] bg-[#faf9fd] text-left dark:border-white/8 dark:bg-white/3">
                      <tr>
                        <th className="px-4 py-2.5">Product</th>
                        <th className="px-3 py-2.5 text-right">Opening</th>
                        <th className="px-3 py-2.5 text-right" title="Bought, transferred in and found in counts">In</th>
                        <th className="px-3 py-2.5 text-right">Sold</th>
                        <th className="px-3 py-2.5 text-right">Services</th>
                        <th className="px-3 py-2.5 text-right" title="Used in salon, damaged, expired and count losses">Used / lost</th>
                        <th className="px-3 py-2.5 text-right" title="Transferred out and returned to supplier">Out</th>
                        <th className="px-3 py-2.5 text-right">Closing</th>
                        <th className="px-3 py-2.5 text-right">Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.id} className="border-b border-[#f2f1f7] last:border-0 dark:border-white/5">
                          <td className="px-4 py-2.5"><p className="font-medium text-gray-900">{r.name}</p><p className="text-[12px] text-gray-500">{catLabel[r.category] ?? r.category} · {r.unit}</p></td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-gray-600">{qtyText(r.opening)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-[#157f5d]">{r.received + r.transfer_in + r.found ? `+${qtyText(r.received + r.transfer_in + r.found)}` : '—'}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{r.sold ? qtyText(r.sold) : '—'}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{r.service ? qtyText(r.service) : '—'}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{r.used + r.written_off ? qtyText(r.used + r.written_off) : '—'}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{r.transfer_out + r.returned ? qtyText(r.transfer_out + r.returned) : '—'}</td>
                          <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-gray-900">{qtyText(r.closing)}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums">{formatAmount(r.closing_value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <p className="text-sm font-semibold text-gray-900">Bought by supplier</p>
                {data.purchases.length === 0 ? <p className="mt-2 text-sm text-gray-500">No purchases recorded in this period.</p> : (
                  <ul className="mt-2 divide-y divide-[#f2f1f7] dark:divide-white/5">
                    {data.purchases.map((p) => (
                      <li key={p.supplier} className="flex items-center justify-between py-2 text-sm"><span className="text-gray-900">{p.supplier} <span className="text-gray-500">· {p.n} {num(p.n) === 1 ? 'delivery' : 'deliveries'}</span></span><span className="font-medium tabular-nums">{formatAmount(num(p.total))}</span></li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="rounded-2xl bg-card p-4 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <p className="text-sm font-semibold text-gray-900">Expired and expiring</p>
                {data.expiring.length === 0 ? <p className="mt-2 text-sm text-gray-500">Nothing expires within 30 days of the period’s end.</p> : (
                  <ul className="mt-2 divide-y divide-[#f2f1f7] dark:divide-white/5">
                    {data.expiring.map((e, i) => {
                      const d = daysUntil(e.expiry_date, today)
                      return (
                        <li key={i} className="flex flex-wrap items-center justify-between gap-x-3 py-2 text-sm">
                          <span className="text-gray-900">{e.item} <span className="text-gray-500">· {qtyText(num(e.quantity))} {e.unit}{branches.length > 1 && e.branch_id ? ` · ${branchName[e.branch_id] ?? ''}` : ''}</span></span>
                          <span className={d < 0 ? 'font-semibold text-[#b42318]' : 'text-[#9a4a12]'}>{expiryLabel(d)} · {formatAmount(num(e.value))}</span>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </div>
          </>
        )}
    </div>
  )
}

'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { useCurrency } from '@/hooks/useCurrency'
import { ReportFilters, rangeFor, useAllowedBranches, type ReportRange } from '@/components/reports/ReportFilters'
import { Button } from '@/components/ui/button'
import { Download, Package, Receipt, Scissors, TrendingUp } from 'lucide-react'

type Sales = {
  sales: number; refunds: number; refunded_amount: number
  gross: number; discounts: number; tax: number
  services: number; products: number; memberships: number; total: number
  by_service: { id: string; name: string; qty: number; amount: number }[]
  by_product: { id: string; name: string; qty: number; amount: number; cost: number }[]
  by_day: { d: string; services: number; products: number }[]
  by_method: { method: string; amount: number; n: number }[]
  tips?: number; gift_card_redeemed?: number; gift_cards_sold?: number; wallet_topped_up?: number; wallet_used?: number
}
type Txn = {
  id: string; created_at: string; client_name: string | null; total: number | null
  payment_status: string | null; payment_method: string | null; service_total: number | null; product_total: number | null
  refund_reason: string | null; branch_id: string | null; subtotal: number | null
}
type Status = 'all' | 'paid' | 'unpaid' | 'refunded'

const STATUS_LABEL: Record<string, string> = { paid: 'Paid', unpaid: 'Unpaid', refunded: 'Refunded' }
const methodLabel = (m: string) => m.replace(/_/g, ' ').replace(/^\w/, (x) => x.toUpperCase())

export default function SalesReportPage() {
  const { ownerId } = useUserContext()
  const { formatAmount } = useCurrency()
  const [range, setRange] = useState<ReportRange>(() => ({ ...rangeFor('month', { from: '', to: '' }), branch: null }))
  const [data, setData] = useState<Sales | null>(null)
  const [txns, setTxns] = useState<Txn[]>([])
  const [status, setStatus] = useState<Status>('all')
  const [tab, setTab] = useState<'services' | 'products'>('services')
  const [loading, setLoading] = useState(true)
  const branchList = useAllowedBranches()
  const branchName = (id: string | null) => branchList.find((b) => b.id === id)?.name ?? '—'
  const [error, setError] = useState<string | null>(null)
  // tax split by services / products (21 Dec update); null before it
  const [taxSplit, setTaxSplit] = useState<{ services: number; products: number; unsplit: number; packages?: number } | null>(null)

  const load = useCallback(async () => {
    if (!ownerId) return
    setLoading(true)
    const supabase = createClient()
    // created_at is stored in UTC; widen by a day either side, then trim to the salon's dates below
    const from = new Date(range.from + 'T00:00:00'); from.setDate(from.getDate() - 1)
    const to = new Date(range.to + 'T00:00:00'); to.setDate(to.getDate() + 2)
    let q = supabase.from('walk_ins')
      .select('id, created_at, client_name, total, payment_status, payment_method, service_total, product_total, refund_reason, branch_id, subtotal')
      .eq('user_id', ownerId).gte('created_at', from.toISOString()).lt('created_at', to.toISOString())
      .order('created_at', { ascending: false }).limit(500)
    if (range.branch) q = q.eq('branch_id', range.branch)
    const [{ data: d, error: e }, t, tx] = await Promise.all([
      supabase.rpc('sales_report', { p_from: range.from, p_to: range.to, p_branch: range.branch }),
      q,
      supabase.rpc('tax_report', { p_from: range.from, p_to: range.to, p_branch: range.branch }),
    ])
    setTaxSplit(tx.error || !tx.data ? null : (tx.data as { services: number; products: number; unsplit: number; packages?: number }))
    if (e) setError(/sales_report/.test(e.message) ? 'Run the 20261129e database update in Supabase to enable this report.' : e.message)
    else { setError(null); setData(d as Sales) }
    const local = (s: string) => new Date(s).toLocaleDateString('en-CA')
    setTxns(((t.data ?? []) as unknown as Txn[]).filter((x) => local(x.created_at) >= range.from && local(x.created_at) <= range.to))
    setLoading(false)
  }, [ownerId, range])

   
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => status === 'all' ? txns : txns.filter((t) => (t.payment_status ?? 'unpaid') === status), [txns, status])
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: txns.length, paid: 0, unpaid: 0, refunded: 0 }
    txns.forEach((t) => { c[t.payment_status ?? 'unpaid'] = (c[t.payment_status ?? 'unpaid'] ?? 0) + 1 })
    return c
  }, [txns])
  const maxDay = Math.max(1, ...(data?.by_day ?? []).map((d) => Number(d.services) + Number(d.products)))
  const rows = tab === 'services' ? data?.by_service ?? [] : data?.by_product ?? []
  const rowsTotal = rows.reduce((s, r) => s + Number(r.amount), 0)

  function csv() {
    if (!data) return
    const out: (string | number)[][] = [['Sales', `${range.from} to ${range.to}`], [], ['Services', data.services], ['Products', data.products], ['Memberships & packages', data.memberships], ['Total (excl. tax)', data.total], ['Discounts', data.discounts], ['Tax', Number(data.tax) + Number(taxSplit?.packages ?? 0)], ...(taxSplit ? [['Tax on services', Number(taxSplit.services)], ['Tax on products', Number(taxSplit.products)], ['Tax on packages & memberships', Number(taxSplit.packages ?? 0)]] : []), ['Refunded', data.refunded_amount], ['Tips (not revenue)', data.tips ?? 0], ['Gift cards sold (not revenue)', data.gift_cards_sold ?? 0], ['Wallet top-ups (not revenue)', data.wallet_topped_up ?? 0], ['Paid from wallets', data.wallet_used ?? 0], [], ['Service', 'Times sold', 'Amount']]
    data.by_service.forEach((r) => out.push([r.name, r.qty, r.amount]))
    out.push([], ['Product', 'Units sold', 'Amount', 'Cost', 'Profit'])
    data.by_product.forEach((r) => out.push([r.name, r.qty, r.amount, r.cost, Number(r.amount) - Number(r.cost)]))
    const blob = new Blob([out.map((r) => r.map((c) => /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(',')).join('\n')], { type: 'text/csv' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `sales-${range.from}-${range.to}.csv`; a.click()
  }

  const mixTotal = data ? Number(data.services) + Number(data.products) : 0

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><TrendingUp className="h-5 w-5 text-primary" /> Sales</h1>
          <p className="mt-1 text-sm text-gray-500">Paid sales after discounts, excluding tax. Refunded sales are left out of the totals.</p>
        </div>
        <Button variant="outline" size="sm" onClick={csv} disabled={!data} className="gap-1.5"><Download className="size-4" /> CSV</Button>
      </div>

      <ReportFilters value={range} onChange={setRange} />

      {error && <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{error}</div>}

      {loading && !data ? (
        <div className="grid gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="sf-skeleton h-24" />)}</div>
      ) : data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { l: 'Total sales', v: data.total, h: `${data.sales} paid sale${data.sales === 1 ? '' : 's'}`, I: Receipt, strong: true },
              { l: 'Services', v: data.services, h: mixTotal ? `${Math.round((Number(data.services) / mixTotal) * 100)}% of checkout sales` : '—', I: Scissors },
              { l: 'Products', v: data.products, h: mixTotal ? `${Math.round((Number(data.products) / mixTotal) * 100)}% of checkout sales` : '—', I: Package },
              { l: 'Memberships & packages', v: data.memberships, h: range.branch ? 'All locations only' : 'Plans and packages sold; old prepaid credit when spent', I: TrendingUp },
            ].map((c) => (
              <div key={c.l} className={`rounded-2xl p-4 shadow-sf-card ring-1 ${c.strong ? 'bg-[#1f1d4f] text-white ring-[#1f1d4f]' : 'bg-card ring-[#e6e5ef] dark:ring-white/8'}`}>
                <div className="flex items-start justify-between">
                  <p className={`text-[11.5px] font-semibold uppercase tracking-[0.05em] ${c.strong ? 'text-white/70' : 'text-gray-500'}`}>{c.l}</p>
                  <c.I className={`size-4 ${c.strong ? 'text-white/70' : 'text-[#6a5fc9]'}`} />
                </div>
                <p className="mt-1 text-[22px] font-bold tracking-tight tabular-nums">{formatAmount(Number(c.v))}</p>
                <p className={`mt-0.5 text-xs ${c.strong ? 'text-white/70' : 'text-gray-500'}`}>{c.h}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {[
              { l: 'Discounts & points redeemed', v: `−${formatAmount(Number(data.discounts))}` },
              { l: 'Tax collected', v: formatAmount(Number(data.tax) + Number(taxSplit?.packages ?? 0)) },
              ...(taxSplit && Number(taxSplit.services) > 0 ? [{ l: '· on services', v: formatAmount(Number(taxSplit.services)) }] : []),
              ...(taxSplit && Number(taxSplit.products) > 0 ? [{ l: '· on products', v: formatAmount(Number(taxSplit.products)) }] : []),
              ...(taxSplit && Number(taxSplit.packages) > 0 ? [{ l: '· on packages & memberships', v: formatAmount(Number(taxSplit.packages)) }] : []),
              { l: `Refunded (${data.refunds})`, v: formatAmount(Number(data.refunded_amount)) },
              ...(Number(data.tips) > 0 ? [{ l: 'Tips (paid to staff)', v: formatAmount(Number(data.tips)) }] : []),
              ...(Number(data.gift_cards_sold) > 0 ? [{ l: 'Gift cards sold (not sales yet)', v: formatAmount(Number(data.gift_cards_sold)) }] : []),
              ...(Number(data.gift_card_redeemed) > 0 ? [{ l: 'Paid with gift cards', v: formatAmount(Number(data.gift_card_redeemed)) }] : []),
              ...(Number(data.wallet_topped_up) > 0 ? [{ l: 'Wallet top-ups (not sales yet)', v: formatAmount(Number(data.wallet_topped_up)) }] : []),
              ...(Number(data.wallet_used) > 0 ? [{ l: 'Paid from wallets', v: formatAmount(Number(data.wallet_used)) }] : []),
            ].map((c) => (
              <div key={c.l} className="flex items-center justify-between rounded-xl bg-card px-4 py-3 text-sm ring-1 ring-[#e6e5ef] dark:ring-white/8">
                <span className="text-gray-500">{c.l}</span><span className="font-semibold tabular-nums text-gray-900">{c.v}</span>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="rounded-2xl bg-card p-5 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-gray-900">Daily sales</p>
                <div className="flex gap-3 text-[11.5px] text-gray-500">
                  <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-[#4b40c4]" /> Services</span>
                  <span className="flex items-center gap-1"><span className="size-2 rounded-sm bg-[#e0a33a]" /> Products</span>
                </div>
              </div>
              {data.by_day.length === 0 ? <p className="py-10 text-center text-sm text-gray-400">No paid sales in this period</p> : (
                <div className="mt-4 flex h-40 items-end gap-1">
                  {data.by_day.map((d) => {
                    const s = Number(d.services), p = Number(d.products)
                    return (
                      <div key={d.d} className="group relative flex h-full flex-1 flex-col justify-end" title={`${d.d}: ${formatAmount(s)} services, ${formatAmount(p)} products`}>
                        <div className="rounded-t-sm bg-[#e0a33a]" style={{ height: `${(p / maxDay) * 100}%` }} />
                        <div className={`bg-[#4b40c4] ${p ? '' : 'rounded-t-sm'}`} style={{ height: `${(s / maxDay) * 100}%` }} />
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="rounded-2xl bg-card p-5 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              <p className="text-sm font-semibold text-gray-900">Payment methods</p>
              {(Number(data.tips) > 0 || Number(data.gift_cards_sold) > 0 || Number(data.gift_card_redeemed) > 0) && (
                <p className="mt-0.5 text-[11.5px] text-gray-500">
                  Money taken{[Number(data.tips) > 0 && 'tips', Number(data.gift_cards_sold) > 0 && 'gift cards sold'].filter(Boolean).length ? `, including ${[Number(data.tips) > 0 && 'tips', Number(data.gift_cards_sold) > 0 && 'gift cards sold'].filter(Boolean).join(' and ')}` : ''}.
                  {Number(data.gift_card_redeemed) > 0 && ' “Gift card” is the part of sales paid with cards bought earlier.'}
                </p>
              )}
              <div className="mt-3 space-y-2.5">
                {data.by_method.length === 0 && <p className="text-sm text-gray-400">Nothing yet</p>}
                {data.by_method.map((m) => (
                  <div key={m.method}>
                    <div className="flex justify-between text-sm"><span className="text-gray-700">{methodLabel(m.method)} <span className="text-gray-400">· {m.n}</span></span><span className="tabular-nums">{formatAmount(Number(m.amount))}</span></div>
                    <div className="mt-1 h-1.5 rounded-full bg-[#efeef5]"><div className="h-full rounded-full bg-[#6a5fc9]" style={{ width: `${(Number(m.amount) / Math.max(1, ...data.by_method.map((x) => Number(x.amount)))) * 100}%` }} /></div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex items-center gap-1 border-b border-[#efeef5] px-4 pt-3 dark:border-white/8">
              {(['services', 'products'] as const).map((k) => (
                <button key={k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-3 pb-2.5 text-sm font-medium ${tab === k ? 'border-primary text-gray-900' : 'border-transparent text-gray-500 hover:text-gray-800'}`}>
                  {k === 'services' ? `By service (${data.by_service.length})` : `By product (${data.by_product.length})`}
                </button>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-[11.5px] uppercase tracking-[0.05em] text-gray-500">
                  <tr>
                    <th className="px-5 py-2.5 font-semibold">{tab === 'services' ? 'Service' : 'Product'}</th>
                    <th className="px-3 py-2.5 text-right font-semibold">{tab === 'services' ? 'Times sold' : 'Units'}</th>
                    <th className="px-3 py-2.5 text-right font-semibold">Sales</th>
                    {tab === 'products' && <><th className="px-3 py-2.5 text-right font-semibold">Cost</th><th className="px-3 py-2.5 text-right font-semibold">Profit</th></>}
                    <th className="px-5 py-2.5 text-right font-semibold">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && <tr><td colSpan={6} className="px-5 py-8 text-center text-gray-400">{tab === 'services' ? 'No services sold through checkout in this period' : 'No products sold in this period. Turn on “Sell to clients at checkout” for a product in Inventory.'}</td></tr>}
                  {rows.map((r) => {
                    const cost = 'cost' in r ? Number(r.cost) : 0
                    return (
                      <tr key={r.id + r.name} className="border-t border-[#f2f1f7] dark:border-white/5">
                        <td className="px-5 py-2.5 text-gray-900">{r.name}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{Number(r.qty)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{formatAmount(Number(r.amount))}</td>
                        {tab === 'products' && <><td className="px-3 py-2.5 text-right tabular-nums text-gray-500">{formatAmount(cost)}</td><td className="px-3 py-2.5 text-right tabular-nums">{formatAmount(Number(r.amount) - cost)}</td></>}
                        <td className="px-5 py-2.5 text-right tabular-nums text-gray-500">{rowsTotal ? Math.round((Number(r.amount) / rowsTotal) * 100) : 0}%</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
              <p className="text-sm font-semibold text-gray-900">Transactions</p>
              <div className="flex gap-1 rounded-lg bg-[#f2f1f7] p-0.5 dark:bg-white/5">
                {(['all', 'paid', 'unpaid', 'refunded'] as Status[]).map((s) => (
                  <button key={s} onClick={() => setStatus(s)} className={`rounded-md px-2.5 py-1 text-[12.5px] font-medium ${status === s ? 'bg-white text-gray-900 shadow-sm dark:bg-white/10' : 'text-gray-500'}`}>
                    {s === 'all' ? 'All' : STATUS_LABEL[s]} <span className="text-gray-400">{counts[s] ?? 0}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="max-h-[420px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card text-left text-[11.5px] uppercase tracking-[0.05em] text-gray-500">
                  <tr><th className="px-5 py-2 font-semibold">Date</th><th className="px-3 py-2 font-semibold">Client</th><th className="px-3 py-2 font-semibold">Location</th><th className="px-3 py-2 text-right font-semibold">Services</th><th className="px-3 py-2 text-right font-semibold">Products</th><th className="px-3 py-2 text-right font-semibold">Total</th><th className="px-5 py-2 font-semibold">Status</th></tr>
                </thead>
                <tbody>
                  {shown.length === 0 && <tr><td colSpan={7} className="px-5 py-8 text-center text-gray-400">No transactions</td></tr>}
                  {shown.map((t) => {
                    const st = t.payment_status ?? 'unpaid'
                    return (
                      <tr key={t.id} className="border-t border-[#f2f1f7] dark:border-white/5">
                        <td className="whitespace-nowrap px-5 py-2 text-gray-600">{new Date(t.created_at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
                        <td className="px-3 py-2 text-gray-900">{t.client_name || 'Walk-in'}</td>
                        <td className="px-3 py-2 text-gray-500">{branchName(t.branch_id)}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatAmount(Number(t.service_total) || Math.max(0, Number(t.subtotal ?? 0) - Number(t.product_total ?? 0)))}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{formatAmount(Number(t.product_total ?? 0))}</td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">{formatAmount(Number(t.total ?? 0))}</td>
                        <td className="px-5 py-2">
                          <span title={t.refund_reason ?? undefined} className={`rounded-full px-2 py-0.5 text-[11.5px] font-medium ${st === 'paid' ? 'bg-emerald-50 text-emerald-700' : st === 'refunded' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'}`}>{STATUS_LABEL[st] ?? st}</span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

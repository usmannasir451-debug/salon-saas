'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Printer, Download, FileSpreadsheet, Search, RotateCcw } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { can } from '@/lib/permissions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { PageLoader } from '@/components/brand/BrandLoader'
import { ReceiptPanel } from '@/components/receipt/ReceiptPanel'
import { formatInvoiceNo, PREPAID_METHOD, saleError } from '@/lib/checkout/sale'
import { ONLINE_PAYMENTS } from '@/components/Sidebar'
import { formatMoney } from '@/lib/region'
import { nowInZone } from '@/lib/calendar'
import { csvBlob, download, xlsxBlob } from '@/lib/xlsx'
import { Pagination } from '@/components/ui/pagination'
import { readPageSize, savePageSize, type PageSize } from '@/lib/pagination'

type Row = {
  id: string; invoice_no: number; kind: 'sale' | 'gift_card_sale' | 'package_sale' | 'wallet_topup'; created_at: string; walk_in_id: string | null
  client_name: string | null; client_phone: string | null; staff: string | null; items: string
  total: number; tax: number; discount: number; tip: number; gift_card: number; amount: number
  methods: { method: string; amount: number }[]; status: 'paid' | 'refunded' | 'gift_card_sale' | 'package_sale' | 'wallet_topup'
}
type Result = { total: number; sums: { sales: number; money: number; tips: number; refunded: number }; rows: Row[] }
type Opt = { id: string; name: string }

const STATUS: Record<Row['status'], { label: string; cls: string }> = {
  paid: { label: 'Paid', cls: 'bg-emerald-50 text-emerald-800' },
  refunded: { label: 'Refunded', cls: 'bg-red-50 text-red-700' },
  gift_card_sale: { label: 'Gift card', cls: 'bg-[#f1f0f7] text-[#3c3591]' },
  package_sale: { label: 'Package', cls: 'bg-primary/10 text-primary' },
  wallet_topup: { label: 'Wallet top-up', cls: 'bg-amber-50 text-amber-800' },
}

function addDays(iso: string, d: number) {
  const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10)
}

/** Orders: every payment taken at the till, with filters, receipts, refunds and export. */
export default function OrdersPage() {
  const { ownerId, role, isOwner, permissions } = useUserContext()
  const sb = useMemo(() => createClient(), [])
  const [tz, setTz] = useState('UTC')
  const [currency, setCurrency] = useState('USD')
  const [today, setToday] = useState(() => new Date().toISOString().slice(0, 10))
  const [preset, setPreset] = useState<'today' | 'yesterday' | '7d' | 'month' | 'custom'>('today')
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [f, setF] = useState({ branch: '', staff: '', service: '', method: '', status: '', q: '' })
  const [q, setQ] = useState('')
  const [staff, setStaff] = useState<Opt[]>([])
  const [services, setServices] = useState<Opt[]>([])
  const [branches, setBranches] = useState<Opt[]>([])
  const [methods, setMethods] = useState<{ value: string; label: string }[]>([])
  const [data, setData] = useState<Result | null>(null)
  const [error, setError] = useState<string | null>(null)
  // pages come from the database (orders_list limit/offset), so large histories stay fast
  const [page, setPage] = useState(1)
  const [size, setSize] = useState<PageSize>(20)
  useEffect(() => { setSize(readPageSize('orders')) }, [])
  const [open, setOpen] = useState<Row | null>(null)
  const [exporting, setExporting] = useState(false)
  const canRefund = can({ isOwner, role, permissions }, 'orders_refund')
  const canDetails = can({ isOwner, role, permissions }, 'orders_details')
  const money = useCallback((n: number) => formatMoney(Number(n) || 0, currency), [currency])

  // salon settings + filter lists
  useEffect(() => {
    if (!ownerId) return
    void (async () => {
      const [p, st, sv, br, bd] = await Promise.all([
        sb.from('profiles').select('salon_timezone, salon_currency, payment_methods').eq('id', ownerId).single(),
        sb.from('staff').select('id, name').eq('user_id', ownerId).order('name'),
        sb.from('services').select('id, name').eq('user_id', ownerId).order('name'),
        sb.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
        sb.rpc('business_today', { p_branch: null }),
      ])
      const zone = p.data?.salon_timezone ?? 'UTC'
      setTz(zone); setCurrency(p.data?.salon_currency ?? 'USD')
      // the business day: a late-night salon's 1 AM orders belong to the evening before
      const d = typeof bd.data === 'string' ? bd.data : nowInZone(zone).date
      setToday(d); setFrom(d); setTo(d)
      const pm = (Array.isArray(p.data?.payment_methods) ? p.data?.payment_methods : [{ value: 'cash', label: 'Cash' }, { value: 'card', label: 'Card' }]) as { value: string; label: string }[]
      setMethods([...pm.map((m) => ({ value: m.value, label: m.label })), { value: 'gift_card', label: 'Gift card' }, { value: 'wallet', label: 'Wallet' }, ...(ONLINE_PAYMENTS ? [{ value: PREPAID_METHOD, label: 'Paid online' }] : [])])
      setStaff((st.data ?? []) as Opt[]); setServices((sv.data ?? []) as Opt[]); setBranches((br.data ?? []) as Opt[])
    })()
  }, [ownerId, sb])

  function choose(p: typeof preset) {
    setPreset(p)
    if (p === 'today') { setFrom(today); setTo(today) }
    if (p === 'yesterday') { const y = addDays(today, -1); setFrom(y); setTo(y) }
    if (p === '7d') { setFrom(addDays(today, -6)); setTo(today) }
    if (p === 'month') { setFrom(today.slice(0, 8) + '01'); setTo(today) }
  }

  const args = useCallback((limit: number, offset: number) => ({
    p_from: from, p_to: to, p_branch: f.branch || null, p_staff: f.staff || null, p_service: f.service || null,
    p_method: f.method || null, p_status: f.status || null, p_q: f.q || null, p_limit: limit, p_offset: offset,
  }), [from, to, f])

  const seq = useRef(0)
  const load = useCallback(async () => {
    if (!ownerId || from > to) return
    setError(null)
    const mine = ++seq.current
    const { data: d, error: e } = await sb.rpc('orders_list', args(size, (page - 1) * size))
    if (mine !== seq.current) return   // a newer page or filter was asked for meanwhile
    if (e) { setError(e.message.includes('orders_list') ? 'Orders need the 11 Dec database update (20261211_orders_receipts.sql).' : e.message.includes('NOT_ALLOWED') ? 'You don’t have access to orders.' : e.message); setData(null); return }
    setData(d as Result)
  }, [ownerId, sb, args, from, to, page, size])

  useEffect(() => { void load() }, [load])
  // new filters start again from the first page
  useEffect(() => { setPage(1); setData(null) }, [args])
  // search waits until typing stops
  useEffect(() => { const t = setTimeout(() => setF((x) => (x.q === q.trim() ? x : { ...x, q: q.trim() })), 350); return () => clearTimeout(t) }, [q])


  async function refund(row: Row) {
    if (!row.walk_in_id) return
    const reason = window.prompt(`Refund ${formatInvoiceNo(row.invoice_no)} (${money(row.amount)})? Products go back into stock; unused gift cards bought in this sale are cancelled; anything paid from the wallet goes back into it. Reason (required — it’s kept in the activity log):`, '')
    if (reason === null) return
    if (reason.trim().length < 3) { toast.error('Enter the reason for the refund'); return }
    const { data: res, error: e } = await sb.rpc('refund_sale', { p_walk_in: row.walk_in_id, p_reason: reason || null, p_restock: true })
    if (e) { toast.error(e.message.includes('NOT_ALLOWED') ? 'Your role can’t refund orders. Ask the owner.' : e.message.includes('REASON_REQUIRED') ? 'Enter the reason for the refund' : e.message.includes('ALREADY_REFUNDED') ? 'This sale was already refunded' : saleError(e.message)); return }
    const out = res as { amount: number; refund_invoice_no: number; wallet_restored?: number } | null
    toast.success(out ? `Refunded ${money(out.amount)} · ${formatInvoiceNo(out.refund_invoice_no)}${Number(out.wallet_restored) > 0 ? ` (${money(Number(out.wallet_restored))} back in the client’s wallet)` : ''}` : 'Sale refunded')
    setOpen(null); void load()
  }

  async function exportRows(kind: 'csv' | 'xlsx') {
    setExporting(true)
    const all: Row[] = []
    for (let off = 0; off < 5000; off += 500) {
      const { data: d, error: e } = await sb.rpc('orders_list', args(500, off))
      if (e) { toast.error(e.message); setExporting(false); return }
      const page = (d as Result).rows; all.push(...page)
      if (page.length < 500) break
    }
    const label = (m: string) => methods.find((x) => x.value === m)?.label ?? m
    const fmtDate = (iso: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'short', timeZone: tz }).format(new Date(iso))
    const rows = [
      ['Invoice', 'Date', 'Client', 'Phone', 'Items', 'Staff', 'Sale total', 'Discount', 'Tax', 'Tip', 'Paid by gift card', 'Money taken', 'Payment', 'Status'],
      ...all.map((r) => [formatInvoiceNo(r.invoice_no), fmtDate(r.created_at), r.client_name ?? '', r.client_phone ?? '', r.items, r.staff ?? '',
        Number(r.total), Number(r.discount), Number(r.tax), Number(r.tip), Number(r.gift_card), Number(r.amount),
        r.methods.map((m) => `${label(m.method)} ${Number(m.amount).toFixed(2)}`).join('; '), STATUS[r.status].label]),
    ]
    const name = `orders-${from}${to !== from ? `-to-${to}` : ''}`
    download(kind === 'csv' ? csvBlob(rows) : xlsxBlob(rows, 'Orders'), `${name}.${kind}`)
    setExporting(false)
    toast.success(`${all.length} orders exported`)
  }

  const fmtTime = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(new Date(iso))
  const sel = 'h-9 rounded-md border border-input bg-white px-2 text-sm text-gray-800'
  const presetBtn = (p: typeof preset, l: string) => (
    <button key={p} type="button" onClick={() => choose(p)} aria-pressed={preset === p}
      className={`h-8 rounded-md px-3 text-[13px] font-medium ${preset === p ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{l}</button>
  )

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Orders</h1>
          <p className="mt-1 text-sm text-gray-500">Every payment taken at the till: open one to see or reprint its receipt.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!data?.total || exporting} onClick={() => exportRows('csv')}><Download className="size-4" /> CSV</Button>
          <Button variant="outline" size="sm" className="gap-1.5" disabled={!data?.total || exporting} onClick={() => exportRows('xlsx')}><FileSpreadsheet className="size-4" /> Excel</Button>
        </div>
      </div>

      <div className="space-y-3 rounded-lg border border-gray-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-1">
          {presetBtn('today', 'Today')}{presetBtn('yesterday', 'Yesterday')}{presetBtn('7d', 'Last 7 days')}{presetBtn('month', 'This month')}
          <span className="mx-2 h-5 w-px bg-gray-200" />
          <input type="date" aria-label="From" value={from} max={to} onChange={(e) => { setPreset('custom'); setFrom(e.target.value) }} className={sel} />
          <span className="text-sm text-gray-400">to</span>
          <input type="date" aria-label="To" value={to} min={from} onChange={(e) => { setPreset('custom'); setTo(e.target.value) }} className={sel} />
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Invoice number, client name or phone" className="h-9 pl-9" />
          </div>
          {branches.length > 1 && (
            <select aria-label="Location" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} className={sel}>
              <option value="">All locations</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <select aria-label="Staff" value={f.staff} onChange={(e) => setF({ ...f, staff: e.target.value })} className={sel}>
            <option value="">All staff</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select aria-label="Service" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} className={sel}>
            <option value="">All services</option>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select aria-label="Payment method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} className={sel}>
            <option value="">All payments</option>{methods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
          <select aria-label="Status" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} className={sel}>
            <option value="">Any status</option><option value="paid">Paid</option><option value="refunded">Refunded</option><option value="gift_card_sale">Gift card only</option><option value="package_sale">Packages &amp; memberships</option><option value="wallet_topup">Wallet top-ups</option>
          </select>
        </div>
      </div>

      {error && <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}
      {!error && !data && <PageLoader className="min-h-[30vh]" />}
      {data && (
        <>
          <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <p><span className="text-gray-500">Orders</span> <span className="ml-1 font-semibold text-gray-900">{data.total}</span></p>
            <p><span className="text-gray-500">Sales</span> <span className="ml-1 font-semibold text-gray-900">{money(data.sums.sales)}</span></p>
            <p><span className="text-gray-500">Money taken</span> <span className="ml-1 font-semibold text-gray-900">{money(data.sums.money)}</span></p>
            {Number(data.sums.tips) > 0 && <p><span className="text-gray-500">Tips</span> <span className="ml-1 font-semibold text-gray-900">{money(data.sums.tips)}</span></p>}
            {data.sums.refunded > 0 && <p><span className="text-gray-500">Refunded</span> <span className="ml-1 font-semibold text-gray-900">{data.sums.refunded}</span></p>}
          </div>
          {data.rows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-gray-300 bg-white py-14 text-center">
              <p className="text-sm font-medium text-gray-900">No orders match</p>
              <p className="mt-1 text-sm text-gray-500">Try a wider date range or clear a filter.</p>
            </div>
          ) : (
            <div className="relative overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="w-full min-w-[860px] text-sm">
                <thead className="border-b border-gray-200 text-left">
                  <tr>
                    <th className="px-4 py-2.5">Invoice</th><th className="px-4 py-2.5">Date</th><th className="px-4 py-2.5">Client</th>
                    <th className="px-4 py-2.5">Items</th><th className="px-4 py-2.5">Staff</th><th className="px-4 py-2.5">Payment</th>
                    <th className="px-4 py-2.5 text-right">Total</th><th className="px-4 py-2.5">Status</th><th className="px-4 py-2.5"><span className="sr-only">Receipt</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.rows.map((r) => (
                    <tr key={r.id} onClick={() => { if (canDetails) setOpen(r) }} className={canDetails ? 'cursor-pointer hover:bg-gray-50' : ''} tabIndex={canDetails ? 0 : -1} onKeyDown={(e) => { if (canDetails && e.key === 'Enter') setOpen(r) }}>
                      <td className="px-4 py-3 font-medium whitespace-nowrap text-gray-900">{formatInvoiceNo(r.invoice_no)}</td>
                      <td className="px-4 py-3 whitespace-nowrap text-gray-600">{fmtTime(r.created_at)}</td>
                      <td className="px-4 py-3"><span className="block text-gray-900">{r.client_name || 'Walk-in client'}</span>{r.client_phone && <span className="block text-xs text-gray-500">{r.client_phone}</span>}</td>
                      <td className="max-w-[260px] px-4 py-3 text-gray-700"><span className="line-clamp-2">{r.items || '—'}</span></td>
                      <td className="px-4 py-3 text-gray-700">{r.staff ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-700">{r.methods.map((m) => methods.find((x) => x.value === m.method)?.label ?? m.method).join(' + ') || '—'}</td>
                      <td className="px-4 py-3 text-right font-medium whitespace-nowrap text-gray-900">{money(r.kind === 'sale' ? r.total : r.amount)}{Number(r.tip) > 0 && <span className="block text-xs font-normal text-gray-500">+ {money(r.tip)} tip</span>}</td>
                      <td className="px-4 py-3"><span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span></td>
                      <td className="px-3 py-3 text-right">
                        {canDetails && <Button size="sm" variant="outline" className="h-8 gap-1.5 whitespace-nowrap" aria-label={`Print receipt ${formatInvoiceNo(r.invoice_no)}`}
                          onClick={(e) => { e.stopPropagation(); setOpen(r) }}><Printer className="size-3.5" /> Print receipt</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="border-t border-gray-100 px-3">
                <Pagination page={page} size={size} total={data.total} onPage={(p) => { setPage(p); window.scrollTo({ top: 0, behavior: 'smooth' }) }}
                  onSize={(n) => { setSize(n); savePageSize('orders', n); setPage(1) }} label="orders" />
              </div>
            </div>
          )}
        </>
      )}

      <Dialog open={!!open} onOpenChange={(o) => { if (!o) setOpen(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{open ? `${formatInvoiceNo(open.invoice_no)}${open.client_name ? ` · ${open.client_name}` : ''}` : ''}</DialogTitle></DialogHeader>
          {open && (
            <ReceiptPanel transactionId={open.id} reprint extraActions={canRefund && open.status === 'paid' && open.walk_in_id ? (
              <Button variant="outline" size="sm" className="gap-1.5 text-red-700 hover:bg-red-50" onClick={() => refund(open)}><RotateCcw className="size-4" /> Refund</Button>
            ) : null} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

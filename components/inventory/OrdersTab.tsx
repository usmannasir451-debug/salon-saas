'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Ban, CheckCheck, ChevronDown, ChevronUp, ClipboardList, Eye, FileText, PackageCheck, Pencil, Plus, Printer, Search, Send } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Pagination, usePaged } from '@/components/ui/pagination'
import { qtyText, type Supplier } from '@/lib/inventory'
import { grnNumber, poError, poNumber, PO_STATUS, receiveProgress, type PORow, type POStatus } from '@/lib/purchase-orders'
import { selectCls, type BranchLite } from './shared'
import { openPrint } from './DocViewDialog'
import { useConfirm } from '@/components/ConfirmProvider'

export type GRNLite = { id: string; po_id: string | null; grn_number: number | null; purchased_on: string; total: number; reference: string | null }
type Filter = 'open' | 'all' | POStatus

/** Purchase orders: drafts, sent, partly received, completed and cancelled — newest first. */
export default function OrdersTab({ orders, grns, suppliers, branches, canManage, formatAmount, onNew, onEdit, onReceive, onView, onSend, onChanged }: {
  orders: PORow[]; grns: GRNLite[]; suppliers: Supplier[]; branches: BranchLite[]; canManage: boolean
  formatAmount: (n: number) => string
  onNew: () => void; onEdit: (o: PORow) => void; onReceive: (o: PORow) => void
  onView: (kind: 'po' | 'grn', id: string) => void; onSend: (o: PORow) => void; onChanged: () => void
}) {
  const askConfirm = useConfirm()
  const [filter, setFilter] = useState<Filter>('open')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const sup = useMemo(() => Object.fromEntries(suppliers.map((s) => [s.id, s.name])), [suppliers])
  const loc = useMemo(() => Object.fromEntries(branches.map((b) => [b.id, b.name])), [branches])
  const byPo = useMemo(() => {
    const m: Record<string, GRNLite[]> = {}
    for (const g of grns) if (g.po_id) (m[g.po_id] ??= []).push(g)
    for (const k of Object.keys(m)) m[k].sort((a, b) => (a.grn_number ?? 0) - (b.grn_number ?? 0))
    return m
  }, [grns])
  const counts = useMemo(() => {
    const c: Record<string, number> = { open: 0, all: orders.length }
    for (const o of orders) { c[o.status] = (c[o.status] ?? 0) + 1; if (['draft', 'sent', 'partial'].includes(o.status)) c.open++ }
    return c
  }, [orders])
  const shown = useMemo(() => {
    const term = q.trim().toLowerCase()
    return orders.filter((o) =>
      (filter === 'all' || (filter === 'open' ? ['draft', 'sent', 'partial'].includes(o.status) : o.status === filter)) &&
      (!term || poNumber(o.number).toLowerCase().includes(term) || (sup[o.supplier_id] ?? '').toLowerCase().includes(term) ||
        o.purchase_order_lines.some((l) => l.name.toLowerCase().includes(term))))
  }, [orders, filter, q, sup])
  const paged = usePaged(shown, 'inventory-orders', [filter, q])
  const today = new Date().toLocaleDateString('en-CA')

  async function act(o: PORow, action: 'cancel' | 'close') {
    const msg = action === 'cancel'
      ? `Cancel ${poNumber(o.number)}? The supplier’s link will show it as cancelled.`
      : `Close ${poNumber(o.number)}? Nothing more will be received on it — use this when the rest isn’t coming.`
    if (!(await askConfirm({ title: action === 'cancel' ? `Cancel ${poNumber(o.number)}?` : `Close ${poNumber(o.number)}?`, body: msg.slice(msg.indexOf('?') + 2), confirmLabel: action === 'cancel' ? 'Cancel order' : 'Close order', cancelLabel: 'Keep it open', danger: action === 'cancel' }))) return
    const reason = action === 'close' ? window.prompt('Why is the rest not coming? (optional)', 'Supplier couldn’t supply the rest') : window.prompt('Reason (optional)', '')
    if (reason === null) return
    setBusy(o.id)
    const { error } = await createClient().rpc('po_set_status', { p_po: o.id, p_action: action, p_reason: reason || null })
    setBusy(null)
    if (error) { toast.error(poError(error.message)); return }
    toast.success(action === 'cancel' ? `${poNumber(o.number)} cancelled` : `${poNumber(o.number)} closed`)
    onChanged()
  }

  return (
    <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-gray-400" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search order no., supplier or product" className="pl-9" aria-label="Search orders" />
        </div>
        <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Status" className={`${selectCls.replace('w-full ', '')} w-auto`}>
          <option value="open">Open ({counts.open})</option>
          <option value="all">All orders ({counts.all})</option>
          {(Object.keys(PO_STATUS) as POStatus[]).map((s) => <option key={s} value={s}>{PO_STATUS[s].label} ({counts[s] ?? 0})</option>)}
        </select>
        {canManage && <Button size="sm" className="gap-1.5" onClick={onNew}><Plus className="size-4" /> New order</Button>}
      </div>

      {shown.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-14 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-[#f1f0f7] text-[#3c3591]"><ClipboardList className="size-5" /></span>
          <p className="mt-3 font-semibold text-gray-900">{orders.length === 0 ? 'No purchase orders yet' : 'No orders match'}</p>
          <p className="mt-1 max-w-md text-sm text-gray-500">{orders.length === 0
            ? 'Order stock from a supplier with agreed prices, send it by email or WhatsApp, then receive each delivery against it — part deliveries included.'
            : 'Try another status or search.'}</p>
          {orders.length === 0 && canManage && <Button size="sm" className="mt-4 gap-1.5" onClick={onNew}><Plus className="size-4" /> Create your first order</Button>}
        </div>
      ) : (
        <ul className="divide-y divide-[#f2f1f7] dark:divide-white/5">
          {paged.rows.map((o) => {
            const isOpen = open === o.id
            const prog = receiveProgress(o.purchase_order_lines.map((l) => ({ quantity: Number(l.quantity), received: Number(l.received) })))
            const late = ['sent', 'partial'].includes(o.status) && o.expected_on && o.expected_on < today
            const st = PO_STATUS[o.status]
            const g = byPo[o.id] ?? []
            const nothingIn = o.purchase_order_lines.every((l) => Number(l.received) === 0)
            return (
              <li key={o.id}>
                <button type="button" onClick={() => setOpen(isOpen ? null : o.id)} aria-expanded={isOpen}
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-[#f8f7fc] dark:hover:bg-white/3">
                  <span className="w-[76px] font-semibold text-gray-900 tabular-nums">{poNumber(o.number)}</span>
                  <div className="min-w-[160px] flex-1">
                    <p className="truncate text-sm font-medium text-gray-900">{sup[o.supplier_id] ?? 'Supplier'}</p>
                    <p className="text-[12px] text-gray-500">{o.order_date}{o.branch_id && branches.length > 1 ? ` · ${loc[o.branch_id] ?? ''}` : ''} · {o.purchase_order_lines.length} {o.purchase_order_lines.length === 1 ? 'product' : 'products'}{o.expected_on ? <span className={late ? ' font-medium text-[#b42318]' : ''}> · {late ? 'was due' : 'due'} {o.expected_on}</span> : null}</p>
                  </div>
                  {o.status === 'partial' && (
                    <span className="hidden w-28 items-center gap-2 sm:flex" title={`${prog.received} of ${prog.ordered} received`}>
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#ecebf3]"><span className="block h-full rounded-full bg-[#d08a16]" style={{ width: `${prog.pct}%` }} /></span>
                      <span className="text-[11.5px] text-gray-500 tabular-nums">{prog.pct}%</span>
                    </span>
                  )}
                  <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${st.tint}`}>{st.label}</span>
                  <span className="w-24 text-right font-semibold text-gray-900 tabular-nums">{formatAmount(Number(o.total))}</span>
                  {isOpen ? <ChevronUp className="size-4 text-gray-400" /> : <ChevronDown className="size-4 text-gray-400" />}
                </button>
                {isOpen && (
                  <div className="space-y-3 bg-[#faf9fd] px-4 pt-1 pb-4 dark:bg-white/3">
                    <table className="w-full text-[13px]">
                      <thead><tr className="text-left text-gray-500"><th className="py-1.5 font-medium">Product</th><th className="py-1.5 text-right font-medium">Ordered</th><th className="py-1.5 text-right font-medium">Received</th><th className="hidden py-1.5 text-right font-medium sm:table-cell">Agreed price</th><th className="py-1.5 text-right font-medium">Amount</th></tr></thead>
                      <tbody>
                        {[...o.purchase_order_lines].sort((a, b) => a.sort - b.sort).map((l) => {
                          const got = Number(l.received), want = Number(l.quantity)
                          return (
                            <tr key={l.id} className="border-t border-[#efeef5] dark:border-white/5">
                              <td className="py-1.5 text-gray-900">{l.name}</td>
                              <td className="py-1.5 text-right tabular-nums">{qtyText(want)} {l.unit_label}</td>
                              <td className={`py-1.5 text-right tabular-nums ${got >= want ? 'text-[#14532f]' : got > 0 ? 'text-[#9a4a12]' : 'text-gray-400'}`}>{qtyText(got)}{got > want ? ` (+${qtyText(got - want)})` : ''}</td>
                              <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">{formatAmount(Number(l.unit_cost))}</td>
                              <td className="py-1.5 text-right font-medium tabular-nums">{formatAmount(Math.round(want * Number(l.unit_cost) * 100) / 100)}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    {o.notes && <p className="text-[12.5px] text-gray-500">Note: {o.notes}</p>}
                    {g.length > 0 && (
                      <div>
                        <p className="mb-1 text-[12px] font-medium text-gray-500">Deliveries received</p>
                        <div className="flex flex-wrap gap-2">
                          {g.map((x) => (
                            <button key={x.id} type="button" onClick={() => onView('grn', x.id)} className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-[12.5px] ring-1 ring-[#e6e5ef] hover:ring-[#cfcbf2] dark:bg-white/5 dark:ring-white/10">
                              <FileText className="size-3.5 text-[#3c3591]" /> <span className="font-medium text-gray-900">{grnNumber(x.grn_number)}</span> <span className="text-gray-500">{x.purchased_on} · {formatAmount(Number(x.total))}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {canManage && ['draft', 'sent', 'partial'].includes(o.status) && (
                        <Button size="sm" className="gap-1.5" onClick={() => onReceive(o)}><PackageCheck className="size-4" /> Receive delivery</Button>
                      )}
                      {canManage && o.status !== 'cancelled' && (
                        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onSend(o)}><Send className="size-4" /> {o.status === 'draft' ? 'Send to supplier' : 'Send again'}</Button>
                      )}
                      <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onView('po', o.id)}><Eye className="size-4" /> View</Button>
                      <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openPrint('po', o.id)}><Printer className="size-4" /> Print</Button>
                      {canManage && ['draft', 'sent'].includes(o.status) && nothingIn && (
                        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onEdit(o)}><Pencil className="size-4" /> Edit</Button>
                      )}
                      {canManage && o.status === 'partial' && (
                        <Button size="sm" variant="outline" className="gap-1.5" disabled={busy === o.id} onClick={() => act(o, 'close')}><CheckCheck className="size-4" /> Close — rest not coming</Button>
                      )}
                      {canManage && ['draft', 'sent'].includes(o.status) && nothingIn && (
                        <Button size="sm" variant="ghost" className="gap-1.5 text-red-600 hover:bg-red-50" disabled={busy === o.id} onClick={() => act(o, 'cancel')}><Ban className="size-4" /> Cancel order</Button>
                      )}
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
        <Pagination page={paged.page} size={paged.size} total={paged.total} onPage={paged.setPage} onSize={paged.setSize} label="orders" />
      </div>
    </div>
  )
}

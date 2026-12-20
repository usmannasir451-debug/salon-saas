'use client'

import { useState } from 'react'
import { ArrowDownToLine, ChevronDown, ChevronUp, Eye, Printer, Send, ShoppingCart, Undo2 } from 'lucide-react'
import { Pagination, usePaged } from '@/components/ui/pagination'
import { grnNumber } from '@/lib/purchase-orders'
import { openPrint } from './DocViewDialog'
import { Button } from '@/components/ui/button'
import { qtyText, type Supplier } from '@/lib/inventory'
import type { PurchaseRow } from './SuppliersTab'
import type { BranchLite } from './shared'

/** Purchase and return history, newest first. */
export default function PurchasesTab({ purchases, suppliers, branches, canManage, formatAmount, onNew, onView, onShare }: {
  purchases: PurchaseRow[]; suppliers: Supplier[]; branches: BranchLite[]; canManage: boolean
  formatAmount: (n: number) => string; onNew: (kind: 'purchase' | 'return') => void
  /** open / send the goods received note of a delivery */
  onView?: (id: string) => void; onShare?: (id: string) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const paged = usePaged(purchases, 'inventory-deliveries')
  const sup = Object.fromEntries(suppliers.map((s) => [s.id, s.name]))
  const loc = Object.fromEntries(branches.map((b) => [b.id, b.name]))
  return (
    <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
        <p className="text-sm text-gray-500">Deliveries received and returns, newest first</p>
        {canManage && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onNew('return')}><Undo2 className="size-4" /> Return to supplier</Button>
            <Button size="sm" className="gap-1.5" onClick={() => onNew('purchase')}><ArrowDownToLine className="size-4" /> Record purchase</Button>
          </div>
        )}
      </div>
      {purchases.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-14 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-[#f1f0f7] text-[#3c3591]"><ShoppingCart className="size-5" /></span>
          <p className="mt-3 font-semibold text-gray-900">No purchases yet</p>
          <p className="mt-1 max-w-sm text-sm text-gray-500">When a delivery arrives, record it here: stock goes up at the right location and you keep the cost, supplier and expiry dates.</p>
        </div>
      ) : (
        <ul className="divide-y divide-[#f2f1f7] dark:divide-white/5">
          {paged.rows.map((p) => {
            const isOpen = open === p.id
            return (
              <li key={p.id}>
                <button type="button" onClick={() => setOpen(isOpen ? null : p.id)} aria-expanded={isOpen}
                  className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-[#f8f7fc] dark:hover:bg-white/3">
                  <span className={`rounded-full px-2.5 py-0.5 text-[12px] font-semibold ${p.kind === 'return' ? 'bg-[#fce1cf] text-[#9a4a12]' : 'bg-[#d3eedb] text-[#14532f]'}`}>{p.kind === 'return' ? 'Return' : grnNumber(p.grn_number) ?? 'Delivery'}</span>
                  <div className="min-w-[180px] flex-1">
                    <p className="text-sm font-medium text-gray-900">{(p.supplier_id && sup[p.supplier_id]) || 'No supplier'}{p.reference ? <span className="font-normal text-gray-500"> · {p.reference}</span> : null}</p>
                    <p className="text-[12px] text-gray-500">{p.purchased_on}{p.branch_id && branches.length > 1 ? ` · ${loc[p.branch_id] ?? ''}` : ''} · {p.lines.length} {p.lines.length === 1 ? 'product' : 'products'}</p>
                  </div>
                  <span className="font-semibold text-gray-900 tabular-nums">{p.kind === 'return' ? '−' : ''}{formatAmount(Number(p.total))}</span>
                  {isOpen ? <ChevronUp className="size-4 text-gray-400" /> : <ChevronDown className="size-4 text-gray-400" />}
                </button>
                {isOpen && (
                  <div className="bg-[#faf9fd] px-4 pb-3 dark:bg-white/3">
                    <table className="w-full text-[13px]">
                      <thead><tr className="text-left text-gray-500"><th className="py-1.5 font-medium">Product</th><th className="py-1.5 text-right font-medium">Qty</th><th className="py-1.5 text-right font-medium">Cost</th><th className="hidden py-1.5 text-right font-medium sm:table-cell">Expiry</th><th className="py-1.5 text-right font-medium">Total</th></tr></thead>
                      <tbody>
                        {p.lines.map((l, i) => (
                          <tr key={i} className="border-t border-[#efeef5] dark:border-white/5">
                            <td className="py-1.5 text-gray-900">{l.name ?? 'Deleted product'}</td>
                            <td className="py-1.5 text-right tabular-nums">{qtyText(Number(l.quantity))}</td>
                            <td className="py-1.5 text-right tabular-nums">{formatAmount(Number(l.unit_cost))}</td>
                            <td className="hidden py-1.5 text-right sm:table-cell">{l.expiry_date ?? '—'}</td>
                            <td className="py-1.5 text-right font-medium tabular-nums">{formatAmount(Math.round(Number(l.quantity) * Number(l.unit_cost) * 100) / 100)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {p.notes && <p className="mt-1.5 text-[12.5px] text-gray-500">{p.notes}</p>}
                    {p.kind === 'purchase' && p.grn_number && onView && (
                      <div className="mt-2.5 flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onView(p.id)}><Eye className="size-4" /> Goods received note</Button>
                        <Button size="sm" variant="outline" className="gap-1.5" onClick={() => openPrint('grn', p.id)}><Printer className="size-4" /> Print</Button>
                        {canManage && onShare && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onShare(p.id)}><Send className="size-4" /> Send to supplier</Button>}
                      </div>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className="border-t border-[#efeef5] px-3 dark:border-white/8">
        <Pagination page={paged.page} size={paged.size} total={paged.total} onPage={paged.setPage} onSize={paged.setSize} label="deliveries and returns" one="delivery or return" />
      </div>
    </div>
  )
}

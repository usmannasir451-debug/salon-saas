'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { qtyText } from '@/lib/inventory'
import { grnNumber, poError, poNumber, remaining, validateReceipt, type PORow, type ReceiveDraft } from '@/lib/purchase-orders'
import { useConfirm } from '@/components/ConfirmProvider'

/**
 * A delivery arrived against an order: record what actually came (part deliveries, more or less than
 * ordered, a changed price). Creates a goods received note; stock goes up at the order's location.
 */
export default function ReceiveDialog({ order, supplierName, formatAmount, onClose, onSaved }: {
  order: PORow
  supplierName: string
  formatAmount: (n: number) => string
  onClose: () => void
  onSaved: (purchaseId: string, status: string) => void
}) {
  const askConfirm = useConfirm()
  const sorted = useMemo(() => [...order.purchase_order_lines].sort((a, b) => a.sort - b.sort), [order])
  // a fresh key per delivery: sending the same delivery twice (double click, retry) is recorded once
  const [clientKey] = useState(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`))
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA'))
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')
  const [asExpense, setAsExpense] = useState(true)
  const [lines, setLines] = useState<ReceiveDraft[]>(() => sorted.map((l) => ({
    po_line_id: l.id, quantity: String(remaining({ quantity: Number(l.quantity), received: Number(l.received) })), unit_cost: String(Number(l.unit_cost)), expiry_date: '',
  })))
  const [saving, setSaving] = useState(false)
  const setLine = (i: number, patch: Partial<ReceiveDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const total = lines.reduce((t, l) => t + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0)

  async function save() {
    const v = validateReceipt(lines, sorted.map((l) => ({ id: l.id, name: l.name, quantity: Number(l.quantity), received: Number(l.received) })))
    if ('error' in v) { toast.error(v.error); return }
    if (v.over.length && !(await askConfirm({ title: 'More than ordered arrived', body: `More than ordered arrived for: ${v.over.join(', ')}. Add the extra to stock as well?`, confirmLabel: 'Add to stock' }))) return
    setSaving(true)
    const { data, error } = await createClient().rpc('po_receive', {
      p: { po_id: order.id, client_key: clientKey, received_on: date, reference: reference.trim() || null, notes: notes.trim() || null,
           record_expense: asExpense, allow_over: v.over.length > 0, lines: v.lines },
    })
    setSaving(false)
    if (error || !data) { toast.error(poError(error?.message ?? '')); return }
    const r = data as { purchase_id: string; grn_number: number; status: string; duplicate: boolean }
    toast.success(r.status === 'completed'
      ? `${grnNumber(r.grn_number)} recorded · ${poNumber(order.number)} is complete`
      : `${grnNumber(r.grn_number)} recorded · the rest of ${poNumber(order.number)} is still to come`)
    onSaved(r.purchase_id, r.status)
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader><DialogTitle>Receive delivery · {poNumber(order.number)}</DialogTitle></DialogHeader>
        <p className="-mt-2 text-sm text-gray-500">From {supplierName}. Enter what actually arrived — leave a line at 0 if it didn’t come this time. Change the cost if the supplier’s price changed.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5"><Label htmlFor="rc-date">Received on</Label><Input id="rc-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="rc-ref">Supplier invoice or delivery note no. <span className="text-gray-400">(optional)</span></Label><Input id="rc-ref" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} placeholder={poNumber(order.number)} /></div>
        </div>

        <div className="overflow-x-auto rounded-xl ring-1 ring-[#efeef5] dark:ring-white/8">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-[#faf9fd] text-left text-[12px] text-gray-500 dark:bg-white/3">
              <tr><th className="px-3 py-2 font-medium">Product</th><th className="px-2 py-2 text-right font-medium">Ordered</th><th className="px-2 py-2 text-right font-medium">Already in</th><th className="px-2 py-2 font-medium">Arrived now</th><th className="px-2 py-2 font-medium">Cost each</th><th className="px-2 py-2 font-medium">Expiry</th></tr>
            </thead>
            <tbody>
              {sorted.map((ol, i) => {
                const l = lines[i]
                const q = Number(l.quantity) || 0
                const over = Number(ol.received) + q > Number(ol.quantity) + 1e-9
                const changed = l.unit_cost !== '' && Math.abs(Number(l.unit_cost) - Number(ol.unit_cost)) > 0.00005
                return (
                  <tr key={ol.id} className="border-t border-[#efeef5] align-top dark:border-white/6">
                    <td className="px-3 py-2.5">
                      <p className="font-medium text-gray-900">{ol.name}</p>
                      {!ol.item_id && <p className="text-[12px] text-red-600">Product deleted — can’t be received</p>}
                    </td>
                    <td className="px-2 py-2.5 text-right whitespace-nowrap tabular-nums">{qtyText(Number(ol.quantity))} {ol.unit_label}</td>
                    <td className="px-2 py-2.5 text-right tabular-nums text-gray-500">{qtyText(Number(ol.received))}</td>
                    <td className="px-2 py-1.5">
                      <Input type="number" min={0} step="any" value={l.quantity} disabled={!ol.item_id} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label={`Arrived now, ${ol.name}`} className="h-8 w-24" />
                      {over && <p className="mt-0.5 flex items-center gap-1 text-[11.5px] text-[#9a4a12]"><AlertTriangle className="size-3" /> more than ordered</p>}
                    </td>
                    <td className="px-2 py-1.5">
                      <Input type="number" min={0} step="any" value={l.unit_cost} disabled={!ol.item_id} onChange={(e) => setLine(i, { unit_cost: e.target.value })} aria-label={`Cost each, ${ol.name}`} className="h-8 w-28" />
                      {changed && <p className="mt-0.5 text-[11.5px] text-[#9a4a12]">agreed {formatAmount(Number(ol.unit_cost))}</p>}
                    </td>
                    <td className="px-2 py-1.5"><Input type="date" value={l.expiry_date} disabled={!ol.item_id} onChange={(e) => setLine(i, { expiry_date: e.target.value })} aria-label={`Expiry date, ${ol.name}`} className="h-8 w-[138px]" /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2 text-[12.5px]">
          <button type="button" className="font-medium text-[#3c3591] hover:underline dark:text-[#cfcbf2]" onClick={() => setLines((ls) => ls.map((l, i) => ({ ...l, quantity: String(remaining({ quantity: Number(sorted[i].quantity), received: Number(sorted[i].received) })) })))}>Everything outstanding</button>
          <span className="text-gray-300">·</span>
          <button type="button" className="font-medium text-[#3c3591] hover:underline dark:text-[#cfcbf2]" onClick={() => setLines((ls) => ls.map((l) => ({ ...l, quantity: '0' })))}>Clear all</button>
        </div>

        <div className="space-y-1.5"><Label htmlFor="rc-notes">Note <span className="text-gray-400">(optional)</span></Label><Input id="rc-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. 2 bottles damaged, sent back" /></div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f6f5fb] px-3 py-2.5 dark:bg-white/5">
          <label className="flex items-center gap-2 text-sm text-gray-800"><input type="checkbox" className="size-4" checked={asExpense} onChange={(e) => setAsExpense(e.target.checked)} /> Record what we paid in Expenses</label>
          <span className="text-sm text-gray-600">This delivery <span className="ml-1 text-base font-bold text-gray-900 tabular-nums">{formatAmount(Math.round(total * 100) / 100)}</span></span>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} Add to stock</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Plus, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { qtyAt, qtyText, stockError, validatePurchaseLines, type InvItem, type PurchaseLineDraft, type StockLevel, type Supplier, perBuy, buyUnit, stockText } from '@/lib/inventory'
import { LocationSelect, selectCls, type BranchLite } from './shared'

const blank = (item_id = '', cost = ''): PurchaseLineDraft => ({ item_id, quantity: '', unit_cost: cost, expiry_date: '' })

/** Record a delivery from a supplier (several products at once), or stock sent back to a supplier. */
export default function PurchaseDialog({ kind, ownerId, items, levels, suppliers, branches, branchId, itemId, formatAmount, onClose, onSaved }: {
  kind: 'purchase' | 'return'
  ownerId: string
  items: InvItem[]
  levels: StockLevel[]
  suppliers: Supplier[]
  branches: BranchLite[]
  /** the location the page is showing; null = ask (All locations) */
  branchId: string | null
  itemId?: string
  formatAmount: (n: number) => string
  onClose: () => void
  onSaved: () => void
}) {
  const first = itemId ? items.find((i) => i.id === itemId) : undefined
  const [loc, setLoc] = useState(branchId ?? '')
  const [supplierId, setSupplierId] = useState(first?.supplier_id ?? '')
  const [newSupplier, setNewSupplier] = useState<string | null>(null)
  const [reference, setReference] = useState('')
  const [date, setDate] = useState(() => new Date().toLocaleDateString('en-CA'))
  const [notes, setNotes] = useState('')
  const [asExpense, setAsExpense] = useState(true)
  const [lines, setLines] = useState<PurchaseLineDraft[]>([blank(first?.id ?? '', first && first.cost_price ? String(Math.round(first.cost_price * perBuy(first) * 100) / 100) : '')])
  const [saving, setSaving] = useState(false)

  const needLoc = branchId === null && branches.length > 1
  const locKey = needLoc ? loc : (branchId ?? '')
  const total = useMemo(() => lines.reduce((t, l) => t + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0), [lines])
  const itemById = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items])
  const setLine = (i: number, patch: Partial<PurchaseLineDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  async function save() {
    if (needLoc && !loc) { toast.error('Choose the location'); return }
    const v = validatePurchaseLines(lines, kind)
    if ('error' in v) { toast.error(v.error); return }
    if (kind === 'return' && !supplierId && !newSupplier?.trim()) { toast.error('Choose the supplier you’re returning to'); return }
    setSaving(true)
    const supabase = createClient()
    let sid = supplierId || null
    if (newSupplier !== null && newSupplier.trim()) {
      const { data, error } = await supabase.from('suppliers').insert({ owner_id: ownerId, name: newSupplier.trim() }).select('id').single()
      if (error || !data) {
        setSaving(false)
        toast.error(error?.code === '23505' ? 'A supplier with that name already exists — pick it from the list' : error?.message ?? 'Could not add the supplier')
        return
      }
      sid = data.id
    }
    const { error } = await supabase.rpc('record_purchase', {
      p: {
        branch_id: locKey || null, supplier_id: sid, kind, reference: reference.trim() || null, purchased_on: date,
        notes: notes.trim() || null, record_expense: kind === 'purchase' && asExpense, lines: v.lines,
      },
    })
    setSaving(false)
    if (error) { toast.error(stockError(error.message)); return }
    toast.success(kind === 'purchase' ? `Purchase recorded · ${v.lines.length} ${v.lines.length === 1 ? 'product' : 'products'} added to stock` : 'Return recorded · stock reduced')
    onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{kind === 'purchase' ? 'Record a purchase' : 'Return to supplier'}</DialogTitle></DialogHeader>
        <p className="-mt-2 text-sm text-gray-500">
          {kind === 'purchase'
            ? 'A delivery arrived. Each product is added to stock at this location, at the cost you paid. Add the expiry date for products that expire, and you’ll be warned before they do.'
            : 'Stock you’re sending back. It’s taken off this location’s stock and kept in the supplier’s history.'}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {needLoc && <LocationSelect id="pu-loc" value={loc} onChange={setLoc} branches={branches} />}
          <div className="space-y-1.5">
            <Label htmlFor="pu-sup">Supplier{kind === 'purchase' && <span className="text-gray-400"> (optional)</span>}</Label>
            {newSupplier === null ? (
              <select id="pu-sup" className={selectCls} value={supplierId} onChange={(e) => { if (e.target.value === '__new') { setNewSupplier(''); setSupplierId('') } else setSupplierId(e.target.value) }}>
                <option value="">{kind === 'purchase' ? 'No supplier' : 'Choose a supplier…'}</option>
                {suppliers.filter((s) => s.is_active || s.id === supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                <option value="__new">+ New supplier…</option>
              </select>
            ) : (
              <div className="flex gap-1">
                <Input id="pu-sup" autoFocus value={newSupplier} onChange={(e) => setNewSupplier(e.target.value)} placeholder="Supplier name" />
                <Button size="icon-sm" variant="ghost" onClick={() => setNewSupplier(null)} aria-label="Pick from the list instead"><X className="size-4" /></Button>
              </div>
            )}
          </div>
          <div className="space-y-1.5"><Label htmlFor="pu-ref">{kind === 'purchase' ? 'Invoice no.' : 'Reference'} <span className="text-gray-400">(optional)</span></Label><Input id="pu-ref" value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="pu-date">Date</Label><Input id="pu-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        </div>

        <div className="space-y-2">
          <div className={`hidden gap-2 px-0.5 text-[12px] font-medium text-gray-500 sm:grid ${kind === 'purchase' ? 'sm:grid-cols-[1fr_90px_110px_140px_32px]' : 'sm:grid-cols-[1fr_90px_110px_32px]'}`}>
            <span>Product</span><span>Quantity</span><span>Cost per unit</span>{kind === 'purchase' && <span>Expiry date</span>}<span />
          </div>
          {lines.map((l, i) => {
            const it = itemById[l.item_id]
            const have = it ? qtyAt(levels, it.id, locKey) : null
            return (
              <div key={i} className={`grid grid-cols-2 gap-2 rounded-xl border border-[#efeef5] p-2 sm:border-0 sm:p-0 ${kind === 'purchase' ? 'sm:grid-cols-[1fr_90px_110px_140px_32px]' : 'sm:grid-cols-[1fr_90px_110px_32px]'}`}>
                <select className={`${selectCls} col-span-2 sm:col-span-1`} value={l.item_id} aria-label={`Product, line ${i + 1}`}
                  onChange={(e) => { const x = itemById[e.target.value]; setLine(i, { item_id: e.target.value, unit_cost: l.unit_cost || (x && x.cost_price ? String(Math.round(x.cost_price * perBuy(x) * 100) / 100) : '') }) }}>
                  <option value="">Choose a product…</option>
                  {items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
                <div className="relative">
                  <Input type="number" min={0} step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label={`Quantity, line ${i + 1}`} className={it ? 'pr-11' : ''} />
                  {it && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[11px] text-gray-400">{buyUnit(it)}</span>}
                </div>
                <Input type="number" min={0} step="any" value={l.unit_cost} onChange={(e) => setLine(i, { unit_cost: e.target.value })} aria-label={`Cost per unit, line ${i + 1}`} placeholder={it ? `Cost per ${buyUnit(it)}` : 'Cost'} />
                {kind === 'purchase' && <Input type="date" value={l.expiry_date} onChange={(e) => setLine(i, { expiry_date: e.target.value })} aria-label={`Expiry date, line ${i + 1}`} />}
                <Button size="icon-sm" variant="ghost" className="justify-self-end" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}><X className="size-4" /></Button>
                {it && kind === 'return' && have !== null && <p className="col-span-2 text-[12px] text-gray-500 sm:col-span-4">{stockText(have, it)} in stock here</p>}
              </div>
            )
          })}
          <Button size="sm" variant="outline" className="gap-1" onClick={() => setLines((ls) => [...ls, blank()])}><Plus className="size-3.5" /> Add another product</Button>
        </div>

        <div className="space-y-1.5"><Label htmlFor="pu-notes">Note <span className="text-gray-400">(optional)</span></Label><Input id="pu-notes" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder={kind === 'return' ? 'Why it’s going back' : ''} /></div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f6f5fb] px-3 py-2.5 dark:bg-white/5">
          {kind === 'purchase' ? (
            <label className="flex items-center gap-2 text-sm text-gray-800"><input type="checkbox" className="size-4" checked={asExpense} onChange={(e) => setAsExpense(e.target.checked)} /> Record what we paid in Expenses</label>
          ) : <span className="text-sm text-gray-600">Value going back</span>}
          <span className="text-sm text-gray-600">Total <span className="ml-1 text-base font-bold text-gray-900 tabular-nums">{formatAmount(Math.round(total * 100) / 100)}</span></span>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {kind === 'purchase' ? 'Add to stock' : 'Record return'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Plus, Sparkles, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { buyUnit, perBuy, qtyAt, stockStatus, stockText, type InvItem, type StockLevel, type Supplier } from '@/lib/inventory'
import { poError, poNumber, validatePOLines, type POLineDraft, type PORow } from '@/lib/purchase-orders'
import { LocationSelect, selectCls, type BranchLite } from './shared'

const blank = (): POLineDraft => ({ item_id: '', quantity: '', unit_cost: '' })
const lastCost = (it?: InvItem) => (it && it.cost_price ? String(Math.round(it.cost_price * perBuy(it) * 100) / 100) : '')

/** Create or edit a purchase order (drafts, and sent orders that nothing has arrived on yet). */
export default function PODialog({ ownerId, order, presetItemId, items, levels, suppliers, branches, branchId, formatAmount, onClose, onSaved }: {
  ownerId: string
  order: PORow | null
  /** start a new order with this product (and its supplier) */
  presetItemId?: string
  items: InvItem[]
  levels: StockLevel[]
  suppliers: Supplier[]
  branches: BranchLite[]
  /** the location the page is showing; null = ask (All locations) */
  branchId: string | null
  formatAmount: (n: number) => string
  onClose: () => void
  /** after saving; send = the user chose "Save and send" */
  onSaved: (id: string, send: boolean) => void
}) {
  const [loc, setLoc] = useState(order?.branch_id ?? branchId ?? '')
  const preset = presetItemId ? items.find((i) => i.id === presetItemId) : undefined
  const [supplierId, setSupplierId] = useState(order?.supplier_id ?? preset?.supplier_id ?? '')
  const [newSupplier, setNewSupplier] = useState<string | null>(null)
  const [orderDate, setOrderDate] = useState(order?.order_date ?? new Date().toLocaleDateString('en-CA'))
  const [expected, setExpected] = useState(order?.expected_on ?? '')
  const [notes, setNotes] = useState(order?.notes ?? '')
  const [lines, setLines] = useState<POLineDraft[]>(() => order
    ? [...order.purchase_order_lines].sort((a, b) => a.sort - b.sort).map((l) => ({ item_id: l.item_id ?? '', quantity: String(Number(l.quantity)), unit_cost: String(Number(l.unit_cost)) }))
    : preset ? [{ item_id: preset.id, quantity: String(Math.max(1, Math.ceil((Math.max(preset.reorder_level * 2, 1) - qtyAt(levels, preset.id, branchId ?? 'all')) / perBuy(preset)))), unit_cost: lastCost(preset) }] : [blank()])
  const [saving, setSaving] = useState<'draft' | 'send' | null>(null)

  const needLoc = !order && branchId === null && branches.length > 1
  const locKey = order ? (order.branch_id ?? '') : needLoc ? loc : (branchId ?? '')
  const itemById = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items])
  const total = useMemo(() => lines.reduce((t, l) => t + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0), [lines])
  const setLine = (i: number, patch: Partial<POLineDraft>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  // products from this supplier that are at or below their reorder level here
  const lowFromSupplier = useMemo(() => {
    if (!supplierId) return []
    return items.filter((it) => it.supplier_id === supplierId && stockStatus(qtyAt(levels, it.id, locKey || 'all'), it.reorder_level) !== 'ok')
  }, [items, levels, supplierId, locKey])

  function addLow() {
    const have = new Set(lines.map((l) => l.item_id))
    const add = lowFromSupplier.filter((it) => !have.has(it.id)).map((it) => {
      const q = qtyAt(levels, it.id, locKey || 'all')
      // enough to get back to twice the reorder level, in whole purchase units
      const need = Math.max(1, Math.ceil((Math.max(it.reorder_level * 2, 1) - q) / perBuy(it)))
      return { item_id: it.id, quantity: String(need), unit_cost: lastCost(it) }
    })
    if (!add.length) { toast.message('Those products are already on the order'); return }
    setLines((ls) => [...ls.filter((l) => l.item_id || l.quantity || l.unit_cost), ...add])
    toast.success(`${add.length} ${add.length === 1 ? 'product' : 'products'} added`)
  }

  async function save(send: boolean) {
    if (needLoc && !loc) { toast.error('Choose the location the order is for'); return }
    if (!supplierId && !newSupplier?.trim()) { toast.error('Choose the supplier'); return }
    const v = validatePOLines(lines)
    if ('error' in v) { toast.error(v.error); return }
    setSaving(send ? 'send' : 'draft')
    const supabase = createClient()
    let sid = supplierId
    if (newSupplier !== null && newSupplier.trim()) {
      const { data, error } = await supabase.from('suppliers').insert({ owner_id: ownerId, name: newSupplier.trim() }).select('id').single()
      if (error || !data) {
        setSaving(null)
        toast.error(error?.code === '23505' ? 'A supplier with that name already exists — pick it from the list' : error?.message ?? 'Could not add the supplier')
        return
      }
      sid = data.id
    }
    const { data, error } = await supabase.rpc('po_save', {
      p: { id: order?.id ?? null, branch_id: locKey || null, supplier_id: sid, order_date: orderDate, expected_on: expected || null, notes: notes.trim() || null, lines: v.lines },
    })
    setSaving(null)
    if (error || !data) { toast.error(poError(error?.message ?? '')); return }
    const r = data as { id: string; number: number }
    toast.success(order ? `${poNumber(r.number)} updated` : `${poNumber(r.number)} saved as a draft`)
    onSaved(r.id, send)
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{order ? `Edit ${poNumber(order.number)}` : 'New purchase order'}</DialogTitle></DialogHeader>
        <p className="-mt-2 text-sm text-gray-500">What you’re ordering and the agreed prices. Nothing changes in stock until the delivery arrives and you receive it against this order.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {needLoc && <LocationSelect id="po-loc" value={loc} onChange={setLoc} branches={branches} label="Deliver to" />}
          <div className="space-y-1.5">
            <Label htmlFor="po-sup">Supplier</Label>
            {newSupplier === null ? (
              <select id="po-sup" className={selectCls} value={supplierId} onChange={(e) => { if (e.target.value === '__new') { setNewSupplier(''); setSupplierId('') } else setSupplierId(e.target.value) }}>
                <option value="">Choose a supplier…</option>
                {suppliers.filter((s) => s.is_active || s.id === supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                <option value="__new">+ New supplier…</option>
              </select>
            ) : (
              <div className="flex gap-1">
                <Input id="po-sup" autoFocus value={newSupplier} onChange={(e) => setNewSupplier(e.target.value)} placeholder="Supplier name" />
                <Button size="icon-sm" variant="ghost" onClick={() => setNewSupplier(null)} aria-label="Pick from the list instead"><X className="size-4" /></Button>
              </div>
            )}
          </div>
          <div className="space-y-1.5"><Label htmlFor="po-date">Order date</Label><Input id="po-date" type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="po-exp">Needed by <span className="text-gray-400">(optional)</span></Label><Input id="po-exp" type="date" value={expected} min={orderDate} onChange={(e) => setExpected(e.target.value)} /></div>
        </div>

        {lowFromSupplier.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f6d7c2] bg-[#fff7f1] px-3 py-2 text-sm text-[#9a4a12] dark:border-white/10 dark:bg-white/5">
            <span>{lowFromSupplier.length} {lowFromSupplier.length === 1 ? 'product from this supplier is' : 'products from this supplier are'} running low here.</span>
            <Button size="sm" variant="outline" className="gap-1.5" onClick={addLow}><Sparkles className="size-3.5" /> Add {lowFromSupplier.length === 1 ? 'it' : 'them'}</Button>
          </div>
        )}

        <div className="space-y-2">
          <div className="hidden gap-2 px-0.5 text-[12px] font-medium text-gray-500 sm:grid sm:grid-cols-[1fr_110px_120px_100px_32px]">
            <span>Product</span><span>Quantity</span><span>Agreed price</span><span className="text-right">Amount</span><span />
          </div>
          {lines.map((l, i) => {
            const it = itemById[l.item_id]
            const have = it ? qtyAt(levels, it.id, locKey || 'all') : null
            return (
              <div key={i} className="grid grid-cols-2 gap-2 rounded-xl border border-[#efeef5] p-2 sm:grid-cols-[1fr_110px_120px_100px_32px] sm:items-center sm:border-0 sm:p-0">
                <select className={`${selectCls} col-span-2 sm:col-span-1`} value={l.item_id} aria-label={`Product, line ${i + 1}`}
                  onChange={(e) => { const x = itemById[e.target.value]; setLine(i, { item_id: e.target.value, unit_cost: l.unit_cost || lastCost(x) }) }}>
                  <option value="">Choose a product…</option>
                  {items.map((x) => <option key={x.id} value={x.id} disabled={x.id !== l.item_id && lines.some((o) => o.item_id === x.id)}>{x.name}</option>)}
                </select>
                <div className="relative">
                  <Input type="number" min={0} step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label={`Quantity, line ${i + 1}`} className={it ? 'pr-14' : ''} />
                  {it && <span className="pointer-events-none absolute top-1/2 right-2.5 max-w-12 -translate-y-1/2 truncate text-[11px] text-gray-400">{buyUnit(it)}</span>}
                </div>
                <Input type="number" min={0} step="any" value={l.unit_cost} onChange={(e) => setLine(i, { unit_cost: e.target.value })} aria-label={`Agreed price, line ${i + 1}`} placeholder={it ? `per ${buyUnit(it)}` : 'Price'} />
                <span className="hidden text-right text-sm font-medium text-gray-900 tabular-nums sm:block">{formatAmount(Math.round((Number(l.quantity) || 0) * (Number(l.unit_cost) || 0) * 100) / 100)}</span>
                <Button size="icon-sm" variant="ghost" className="justify-self-end" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}><X className="size-4" /></Button>
                {it && have !== null && <p className="col-span-2 text-[12px] text-gray-500 sm:col-span-5">{stockText(have, it)} in stock{locKey ? ' here' : ''}{it.reorder_level ? ` · reorder at ${stockText(it.reorder_level, it)}` : ''}</p>}
              </div>
            )
          })}
          <Button size="sm" variant="outline" className="gap-1" onClick={() => setLines((ls) => [...ls, blank()])}><Plus className="size-3.5" /> Add another product</Button>
        </div>

        <div className="space-y-1.5"><Label htmlFor="po-notes">Note for the supplier <span className="text-gray-400">(optional)</span></Label><Input id="po-notes" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Please deliver before 10am" /></div>

        <div className="flex items-center justify-end rounded-xl bg-[#f6f5fb] px-3 py-2.5 dark:bg-white/5">
          <span className="text-sm text-gray-600">Order total <span className="ml-1 text-base font-bold text-gray-900 tabular-nums">{formatAmount(Math.round(total * 100) / 100)}</span></span>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button variant="outline" size="sm" onClick={() => save(false)} disabled={!!saving} className="gap-1.5">{saving === 'draft' && <Loader2 className="size-4 animate-spin" />} {order ? 'Save changes' : 'Save as draft'}</Button>
          <Button size="sm" onClick={() => save(true)} disabled={!!saving} className="gap-1.5">{saving === 'send' && <Loader2 className="size-4 animate-spin" />} Save and send</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

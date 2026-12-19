'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Plus, Scissors, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { buyUnit, changeFactor, perBuy, qtyText, stockError, unitFactor, type InvItem, type Supplier } from '@/lib/inventory'
import { LocationSelect, UNITS, selectCls, type BranchLite } from './shared'

type Usage = { service_id: string; item_id: string; quantity: number }

/** Add or edit a product: details, supplier, retail price and which services use it. */
export default function ProductDialog({ item, ownerId, isOwner, catLabel, services, usage, suppliers, branches, branchId, onClose, onSaved }: {
  item: InvItem | null; ownerId: string; isOwner: boolean; catLabel: Record<string, string>
  services: { id: string; name: string }[]; usage: Usage[]; suppliers: Supplier[]; branches: BranchLite[]
  /** where opening stock goes; null = ask (All locations) */
  branchId: string | null
  onClose: () => void; onSaved: () => void
}) {
  const [f, setF] = useState({
    name: item?.name ?? '', category: item?.category ?? 'hair_products', unit: item?.unit ?? 'pcs',
    // bought as (e.g. bottle) and how much of `unit` one holds; cost, reorder level and opening stock are per bought unit
    buy: item ? buyUnit(item) : 'pcs', per: String(item ? perBuy(item) : 1),
    quantity: item ? '' : '0',
    reorder_level: String(item ? Math.round((Number(item.reorder_level ?? 0) / perBuy(item)) * 1000) / 1000 : 2),
    cost_price: item?.cost_price != null ? String(Math.round(Number(item.cost_price) * perBuy(item) * 100) / 100) : '',
    supplier_id: item?.supplier_id ?? '', expiry: '',
    selling_price: item?.selling_price != null ? String(item.selling_price) : '', sell_in_pos: item?.sell_in_pos ?? false,
  })
  const [loc, setLoc] = useState(branchId ?? '')
  const [asExpense, setAsExpense] = useState(true)
  const [links, setLinks] = useState<{ service_id: string; quantity: string }[]>(usage.map((u) => ({ service_id: u.service_id, quantity: String(u.quantity) })))
  const [newCat, setNewCat] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const needLoc = !item && branchId === null && branches.length > 1
  const split = f.buy !== f.unit                       // bought in one unit, used in another
  const std = split ? unitFactor(f.buy, f.unit) : 1    // kg→g, L→ml: fixed
  const per = split ? (std ?? Math.max(Number(f.per) || 0, 0)) : 1
  const next = { unit: f.unit, purchase_unit: split ? f.buy : null, per_purchase: per }
  const unitsChanged = !!item && (item.unit !== next.unit || (item.purchase_unit || null) !== next.purchase_unit || perBuy(item) !== per)
  const factor = item && unitsChanged ? changeFactor(item, next) : 1
  const currentQty = Number(item?.quantity ?? 0)
  const opening = Math.max(0, Number(f.quantity || 0))

  async function save() {
    if (!f.name.trim()) { toast.error('Give the product a name'); return }
    const cost = Number(f.cost_price || 0)
    if (cost < 0) { toast.error('Cost can’t be negative'); return }
    if (needLoc && opening > 0 && !loc) { toast.error('Choose where the opening stock is'); return }
    if (split && !(per > 0)) { toast.error(`Enter how much one ${f.buy} holds`); return }
    const cleanLinks = links.filter((l) => l.service_id && Number(l.quantity) > 0)
    if (new Set(cleanLinks.map((l) => l.service_id)).size !== cleanLinks.length) { toast.error('Each service can only be listed once'); return }
    const sellPrice = f.selling_price === '' ? null : Number(f.selling_price)
    if (f.sell_in_pos && !(sellPrice !== null && sellPrice >= 0)) { toast.error('Enter a selling price to sell it at checkout'); return }
    setSaving(true)
    const supabase = createClient()
    let category = f.category
    if (newCat !== null && newCat.trim()) {
      category = newCat.trim()
      await supabase.from('custom_inventory_categories').insert({ user_id: ownerId, name: category })
    }
    const supplierName = suppliers.find((s) => s.id === f.supplier_id)?.name ?? null
    const payload = {
      name: f.name.trim(), category,
      // stored per counting unit (e.g. per g); entered per bought unit (e.g. per bottle)
      reorder_level: Math.max(0, Number(f.reorder_level || 0)) * per, cost_price: cost / per,
      supplier_id: f.supplier_id || null, supplier: supplierName,
      selling_price: sellPrice, sell_in_pos: f.sell_in_pos,
    }
    let id = item?.id
    if (item) {
      if (unitsChanged) {
        const { error: ue } = await supabase.rpc('set_item_units', { p_item: item.id, p_unit: next.unit, p_purchase_unit: next.purchase_unit, p_per_purchase: per })
        if (ue) { setSaving(false); toast.error(stockError(ue.message)); return }
      }
      const { error } = await supabase.from('inventory_items').update(payload).eq('id', item.id)
      if (error) { setSaving(false); toast.error(error.message); return }
    } else {
      const unitCols = split ? { unit: f.unit, purchase_unit: f.buy, per_purchase: per } : { unit: f.unit }
      const { data, error } = await supabase.from('inventory_items').insert({ ...payload, ...unitCols, user_id: ownerId, quantity: 0 }).select('id').single()
      if (error || !data) { setSaving(false); toast.error(error ? stockError(error.message) : 'Could not save'); return }
      id = data.id
      // Opening stock is recorded as a purchase: it shows in stock history, keeps the expiry date and (optionally) goes to Expenses
      if (opening > 0) {
        const { error: e1 } = await supabase.rpc('record_purchase', {
          p: {
            branch_id: (needLoc ? loc : branchId) || null, supplier_id: f.supplier_id || null, reference: 'Opening stock',
            record_expense: asExpense && cost > 0, lines: [{ item_id: data.id, quantity: opening, unit_cost: cost, expiry_date: f.expiry || null }],
          },
        })
        if (e1) toast.error(`Product saved, but opening stock failed: ${stockError(e1.message)}`)
      }
    }
    if (isOwner && id) {
      await supabase.from('service_products').delete().eq('item_id', id)
      if (cleanLinks.length) {
        const { error } = await supabase.from('service_products').insert(cleanLinks.map((l) => ({ owner_id: ownerId, service_id: l.service_id, item_id: id, quantity: Number(l.quantity) })))
        if (error) { setSaving(false); toast.error(`Product saved, but service usage failed: ${error.message}`); return }
      }
    }
    setSaving(false)
    toast.success(item ? 'Product updated' : 'Product added')
    onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader><DialogTitle>{item ? 'Edit product' : 'Add product'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="p-n">Name</Label><Input id="p-n" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Developer 20 vol" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="p-c">Category</Label>
              {newCat === null ? (
                <select id="p-c" className={selectCls} value={f.category} onChange={(e) => { if (e.target.value === '__new') setNewCat(''); else setF({ ...f, category: e.target.value }) }}>
                  {Object.entries(catLabel).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  <option value="__new">+ New category…</option>
                </select>
              ) : (
                <div className="flex gap-1"><Input id="p-c" autoFocus value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="Category name" /><Button size="icon-sm" variant="ghost" onClick={() => setNewCat(null)} aria-label="Pick from the list instead"><X className="size-4" /></Button></div>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="p-b">Bought as</Label>
              <select id="p-b" className={selectCls} value={f.buy} onChange={(e) => { const b = e.target.value; setF({ ...f, buy: b, per: String(unitFactor(b, f.unit) ?? f.per) }) }}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>
            </div>
          </div>
          <div className="rounded-xl bg-[#f6f5fb] p-3 dark:bg-white/5">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="p-u">Used &amp; counted in</Label>
                <select id="p-u" className={selectCls} value={f.unit} onChange={(e) => { const u = e.target.value; setF({ ...f, unit: u, per: String(unitFactor(f.buy, u) ?? f.per) }) }}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select>
              </div>
              {split && (
                <div className="space-y-1.5">
                  <Label htmlFor="p-per">1 {f.buy} holds</Label>
                  <div className="relative">
                    <Input id="p-per" type="number" min={0} step="any" value={std ?? f.per} disabled={std !== null} onChange={(e) => setF({ ...f, per: e.target.value })} className="pr-12" />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] text-gray-400">{f.unit}</span>
                  </div>
                </div>
              )}
            </div>
            <p className="mt-2 text-[12px] text-gray-500">
              {split
                ? `Buy and sell it by the ${f.buy}; services use it in ${f.unit}. Buying 10 ${f.buy} adds ${qtyText(10 * per)} ${f.unit}.`
                : 'If you buy it in bottles but use it in grams or ml, choose the bottle under “Bought as”.'}
            </p>
            {item && unitsChanged && (
              factor === null
                ? <p className="mt-1.5 text-[12px] font-medium text-[#b42318]">{currentQty > 0 ? `This can’t be converted from ${item.unit}. Choose “Bought as: ${item.unit}” to say how much one holds.` : 'Only the label changes (nothing in stock yet).'}</p>
                : factor !== 1 && <p className="mt-1.5 text-[12px] font-medium text-[#3c3591]">Stock, history and service usage are converted: {qtyText(currentQty)} {item.unit} become {qtyText(Math.round(currentQty * factor * 100) / 100)} {f.unit}. Stock value doesn’t change.</p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="p-r">Reorder at ({f.buy})</Label><Input id="p-r" type="number" min={0} step="any" value={f.reorder_level} onChange={(e) => setF({ ...f, reorder_level: e.target.value })} /></div>
            <div className="space-y-1.5"><Label htmlFor="p-cost">Cost per {f.buy}</Label><Input id="p-cost" type="number" min={0} step="any" value={f.cost_price} onChange={(e) => setF({ ...f, cost_price: e.target.value })} />
              {split && Number(f.cost_price) > 0 && per > 0 && <p className="text-[11.5px] text-gray-400">= {(Number(f.cost_price) / per).toFixed(per >= 100 ? 4 : 2)} per {f.unit}</p>}</div>
          </div>
          <p className="-mt-1 text-[12px] text-gray-500">Each location is warned when its own stock reaches the reorder level.</p>
          <div className="space-y-1.5">
            <Label htmlFor="p-s">Usual supplier <span className="text-gray-400">(optional)</span></Label>
            <select id="p-s" className={selectCls} value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}>
              <option value="">None</option>
              {suppliers.filter((s) => s.is_active || s.id === f.supplier_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>

          {!item && (
            <div className="rounded-xl border border-[#e6e5ef] p-3 dark:border-white/10">
              <p className="text-sm font-semibold text-gray-900">Opening stock</p>
              <div className="mt-2 grid grid-cols-2 gap-3">
                {needLoc && <div className="col-span-2"><LocationSelect id="p-loc" value={loc} onChange={setLoc} branches={branches} /></div>}
                <div className="space-y-1.5"><Label htmlFor="p-q">Quantity ({f.buy})</Label><Input id="p-q" type="number" min={0} step="any" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="p-x">Expiry date <span className="text-gray-400">(optional)</span></Label><Input id="p-x" type="date" value={f.expiry} onChange={(e) => setF({ ...f, expiry: e.target.value })} /></div>
              </div>
              {opening > 0 && Number(f.cost_price) > 0 && (
                <label className="mt-2.5 flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-4" checked={asExpense} onChange={(e) => setAsExpense(e.target.checked)} />
                  Record this purchase ({(opening * Number(f.cost_price)).toLocaleString()} total) in Expenses
                </label>
              )}
            </div>
          )}

          {/* retail */}
          <div className="rounded-xl border border-[#e6e5ef] p-3 dark:border-white/10">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-gray-900">
              <input type="checkbox" className="size-4" checked={f.sell_in_pos} onChange={(e) => setF({ ...f, sell_in_pos: e.target.checked })} />
              Sell to clients at checkout
            </label>
            <p className="mt-0.5 text-[12.5px] text-gray-500">Shows under Products at checkout. Sales and service use both come out of the same stock.</p>
            {f.sell_in_pos && (
              <div className="mt-2.5 grid grid-cols-2 gap-3">
                <div className="space-y-1.5"><Label htmlFor="p-sp">Selling price per {f.buy}</Label><Input id="p-sp" type="number" min={0} step="any" value={f.selling_price} onChange={(e) => setF({ ...f, selling_price: e.target.value })} /></div>
                <div className="space-y-1.5"><Label>Margin</Label>
                  <p className="flex h-9 items-center rounded-[10px] bg-[#f6f5fb] px-3 text-sm font-semibold text-gray-900 dark:bg-white/5">
                    {Number(f.selling_price) > 0 ? `${Math.round(((Number(f.selling_price) - Number(f.cost_price || 0)) / Number(f.selling_price)) * 100)}%` : '—'}
                  </p>
                </div>
              </div>
            )}
          </div>
          {item && <p className="text-[12px] text-gray-500">To change the quantity, record a purchase or use Adjust, so the change is kept in stock history.</p>}

          {/* service usage */}
          <div className="rounded-xl border border-[#e6e5ef] p-3 dark:border-white/10">
            <p className="flex items-center gap-1.5 text-sm font-semibold text-gray-900"><Scissors className="size-4 text-[#8a80d9]" /> Used in services <span className="font-normal text-gray-400">(optional)</span></p>
            <p className="mt-0.5 text-[12.5px] text-gray-500">How much one service uses. It’s deducted automatically, at the location where the service is checked out.</p>
            <p className="mt-1 text-[12px] text-gray-400">{split ? `Enter the ${f.unit} one service uses, e.g. 15.` : `Tip: if one ${f.unit} lasts about 20 services, enter 0.05 (1 ÷ 20).`}</p>
            <div className="mt-2.5 space-y-2">
              {links.map((l, i) => (
                <div key={i} className="flex items-center gap-2">
                  <select className={selectCls} value={l.service_id} disabled={!isOwner} onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, service_id: e.target.value } : x)))} aria-label="Service">
                    <option value="">Choose a service…</option>
                    {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <div className="relative w-36 shrink-0">
                    <Input type="number" min={0} step="any" value={l.quantity} disabled={!isOwner} onChange={(e) => setLinks(links.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} className="pr-12" aria-label="Amount per service" />
                    <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] text-gray-400">{f.unit}</span>
                  </div>
                  {isOwner && <Button size="icon-sm" variant="ghost" onClick={() => setLinks(links.filter((_, j) => j !== i))} aria-label="Remove"><X className="size-4" /></Button>}
                </div>
              ))}
              {isOwner ? (
                <Button size="sm" variant="outline" onClick={() => setLinks([...links, { service_id: '', quantity: '' }])} className="gap-1"><Plus className="size-3.5" /> Link a service</Button>
              ) : <p className="text-[12px] text-gray-500">Only the owner can change service usage.</p>}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {item ? 'Save changes' : 'Add product'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

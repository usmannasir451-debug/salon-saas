'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Mail, Pencil, Phone, Plus, Truck } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { InvItem, Supplier } from '@/lib/inventory'
import { useConfirm } from '@/components/ConfirmProvider'

export type PurchaseRow = {
  id: string; kind: 'purchase' | 'return'; supplier_id: string | null; branch_id: string | null; reference: string | null
  purchased_on: string; total: number; notes: string | null; lines: { name: string | null; quantity: number; unit_cost: number; expiry_date: string | null }[]
  /** goods received note number and the order it was received against (23 Dec update) */
  grn_number?: number | null; po_id?: string | null
}

/** Suppliers with what the salon buys from them. */
export default function SuppliersTab({ ownerId, suppliers, items, purchases, canManage, canDelete, formatAmount, onChanged }: {
  ownerId: string; suppliers: Supplier[]; items: InvItem[]; purchases: PurchaseRow[]; canManage: boolean; canDelete: boolean
  formatAmount: (n: number) => string; onChanged: () => void
}) {
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null)
  const yearStart = `${new Date().getFullYear()}-01-01`

  return (
    <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#efeef5] p-3 dark:border-white/8">
        <p className="text-sm text-gray-500">{suppliers.length} {suppliers.length === 1 ? 'supplier' : 'suppliers'}</p>
        {canManage && <Button size="sm" className="gap-1.5" onClick={() => setEditing('new')}><Plus className="size-4" /> Add supplier</Button>}
      </div>
      {suppliers.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-14 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-[#f1f0f7] text-[#3c3591]"><Truck className="size-5" /></span>
          <p className="mt-3 font-semibold text-gray-900">No suppliers yet</p>
          <p className="mt-1 max-w-sm text-sm text-gray-500">Add the companies you buy from, then pick them when you record a purchase to keep a full buying history.</p>
        </div>
      ) : (
        <ul className="divide-y divide-[#f2f1f7] dark:divide-white/5">
          {suppliers.map((s) => {
            const bought = purchases.filter((p) => p.supplier_id === s.id && p.kind === 'purchase')
            const thisYear = bought.filter((p) => p.purchased_on >= yearStart).reduce((t, p) => t + Number(p.total), 0)
            const products = items.filter((i) => i.supplier_id === s.id)
            return (
              <li key={s.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <div className="min-w-[200px] flex-1">
                  <p className="font-semibold text-gray-900">{s.name}{!s.is_active && <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-500">Not in use</span>}</p>
                  <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12.5px] text-gray-500">
                    {s.contact_name && <span>{s.contact_name}</span>}
                    {s.phone && <a href={`tel:${s.phone}`} className="inline-flex items-center gap-1 hover:text-gray-900"><Phone className="size-3" />{s.phone}</a>}
                    {s.email && <a href={`mailto:${s.email}`} className="inline-flex items-center gap-1 hover:text-gray-900"><Mail className="size-3" />{s.email}</a>}
                  </p>
                  {products.length > 0 && <p className="mt-1 text-[12.5px] text-gray-500">Supplies: {products.slice(0, 4).map((p) => p.name).join(', ')}{products.length > 4 ? ` and ${products.length - 4} more` : ''}</p>}
                </div>
                <div className="text-right text-[12.5px] text-gray-500">
                  <p><span className="font-semibold text-gray-900 tabular-nums">{formatAmount(Math.round(thisYear * 100) / 100)}</span> bought this year</p>
                  <p>{bought.length ? `Last purchase ${bought[0].purchased_on}` : 'No purchases yet'}</p>
                </div>
                {canManage && <Button size="icon-sm" variant="ghost" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}><Pencil className="size-3.5" /></Button>}
              </li>
            )
          })}
        </ul>
      )}
      {editing && <SupplierDialog ownerId={ownerId} supplier={editing === 'new' ? null : editing} canDelete={canDelete}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); onChanged() }} />}
    </div>
  )
}

function SupplierDialog({ ownerId, supplier, canDelete, onClose, onSaved }: {
  ownerId: string; supplier: Supplier | null; canDelete: boolean; onClose: () => void; onSaved: () => void
}) {
  const askConfirm = useConfirm()
  const [f, setF] = useState({
    name: supplier?.name ?? '', contact_name: supplier?.contact_name ?? '', phone: supplier?.phone ?? '', email: supplier?.email ?? '',
    address: supplier?.address ?? '', notes: supplier?.notes ?? '', is_active: supplier?.is_active ?? true,
  })
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!f.name.trim()) { toast.error('Give the supplier a name'); return }
    if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) { toast.error('That email address doesn’t look right'); return }
    setSaving(true)
    const row = {
      name: f.name.trim(), contact_name: f.contact_name.trim() || null, phone: f.phone.trim() || null, email: f.email.trim() || null,
      address: f.address.trim() || null, notes: f.notes.trim() || null, is_active: f.is_active,
    }
    const supabase = createClient()
    const { error } = supplier
      ? await supabase.from('suppliers').update(row).eq('id', supplier.id)
      : await supabase.from('suppliers').insert({ ...row, owner_id: ownerId })
    setSaving(false)
    if (error) { toast.error(error.code === '23505' ? 'You already have a supplier with that name' : error.message); return }
    toast.success(supplier ? 'Supplier updated' : 'Supplier added')
    onSaved()
  }

  async function remove() {
    if (!supplier || !(await askConfirm({ title: `Delete ${supplier.name}?`, body: 'Past purchases are kept but will no longer show the supplier.', confirmLabel: 'Delete', danger: true }))) return
    const { error } = await createClient().from('suppliers').delete().eq('id', supplier.id)
    if (error) { toast.error(error.message); return }
    toast.success('Supplier deleted')
    onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{supplier ? 'Edit supplier' : 'Add supplier'}</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="su-n">Name</Label><Input id="su-n" value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Beauty Supply Co" /></div>
          <div className="space-y-1.5"><Label htmlFor="su-c">Contact person</Label><Input id="su-c" value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor="su-p">Phone</Label><Input id="su-p" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="su-e">Email</Label><Input id="su-e" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="su-a">Address</Label><Input id="su-a" value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></div>
          <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="su-no">Notes</Label><Input id="su-no" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Payment terms, delivery days, account no." /></div>
          {supplier && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" className="size-4" checked={f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} /> Still buying from them</label>}
        </div>
        <DialogFooter className="sm:justify-between">
          {supplier && canDelete ? <Button variant="ghost" size="sm" className="text-red-600 hover:bg-red-50" onClick={remove}>Delete</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {supplier ? 'Save changes' : 'Add supplier'}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

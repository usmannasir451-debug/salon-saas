'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { ArrowLeftRight, ClipboardCheck, Loader2, Minus, Trash } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { qtyAt, qtyText, stockError, type InvItem, type StockLevel } from '@/lib/inventory'
import { LocationSelect, selectCls, type BranchLite } from './shared'

export type MoveKind = 'used' | 'damaged' | 'count' | 'transfer'

/** Take stock out (used, damaged), correct it after counting, or send it to another location. */
export default function MoveDialog({ item, initialKind, levels, branches, branchId, onClose, onSaved }: {
  item: InvItem; initialKind: MoveKind; levels: StockLevel[]; branches: BranchLite[]
  /** the location the page is showing; null = ask (All locations) */
  branchId: string | null
  onClose: () => void; onSaved: () => void
}) {
  const [kind, setKind] = useState<MoveKind>(initialKind)
  const [loc, setLoc] = useState(branchId ?? '')
  const [to, setTo] = useState('')
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  const multi = branches.length > 1
  const needLoc = branchId === null && multi
  const here = needLoc ? loc : (branchId ?? '')
  const have = needLoc && !loc ? null : qtyAt(levels, item.id, here)
  const n = Number(qty)
  const preview = have === null || qty === '' ? null : kind === 'count' ? n : Math.max(0, have - n)

  async function save() {
    if (needLoc && !loc) { toast.error('Choose the location'); return }
    if (kind === 'count' ? !(qty !== '' && n >= 0) : !(n > 0)) { toast.error('Enter a quantity'); return }
    if (kind !== 'count' && have !== null && n > have) { toast.error(`Only ${qtyText(have)} ${item.unit} in stock here`); return }
    if (kind === 'transfer' && !to) { toast.error('Choose where it’s going'); return }
    setSaving(true)
    const supabase = createClient()
    const { error } = kind === 'transfer'
      ? await supabase.rpc('transfer_stock', { p_item: item.id, p_from: here, p_to: to, p_qty: n, p_note: note || null })
      : await supabase.rpc('adjust_stock', {
          p_item: item.id, p_kind: kind, p_delta: kind === 'count' ? null : n, p_set_to: kind === 'count' ? n : null,
          p_note: note || null, p_unit_cost: null, p_branch: here || null,
        })
    setSaving(false)
    if (error) { toast.error(stockError(error.message)); return }
    toast.success(kind === 'transfer'
      ? `${qtyText(n)} ${item.unit} sent to ${branches.find((b) => b.id === to)?.name ?? 'the other location'}`
      : `${item.name}: ${qtyText(preview ?? 0)} ${item.unit} in stock`)
    onSaved()
  }

  const opts: { k: MoveKind; label: string; icon: React.ElementType }[] = [
    { k: 'used', label: 'Used', icon: Minus },
    { k: 'damaged', label: 'Damaged', icon: Trash },
    { k: 'count', label: 'Count', icon: ClipboardCheck },
    ...(multi ? [{ k: 'transfer' as const, label: 'Transfer', icon: ArrowLeftRight }] : []),
  ]

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{item.name}</DialogTitle></DialogHeader>
        {have !== null && <p className="-mt-2 text-sm text-gray-500">In stock{multi && here ? ` at ${branches.find((b) => b.id === here)?.name}` : ''}: <span className="font-semibold text-gray-900">{qtyText(have)} {item.unit}</span></p>}
        <div role="tablist" aria-label="What happened" className={`grid gap-1 rounded-[11px] bg-[#ecebf3] p-[3px] text-[13px] dark:bg-muted ${opts.length === 4 ? 'grid-cols-4' : 'grid-cols-3'}`}>
          {opts.map((o) => (
            <button key={o.k} role="tab" aria-selected={kind === o.k} type="button" onClick={() => setKind(o.k)} className={`flex items-center justify-center gap-1 rounded-[8px] px-2 py-1.5 font-medium transition ${kind === o.k ? 'bg-card text-gray-900 shadow-sm' : 'text-gray-500'}`}><o.icon className="size-3.5" /> {o.label}</button>
          ))}
        </div>
        <p className="text-[12.5px] text-gray-500">
          {kind === 'used' && 'Used in the salon outside a linked service (e.g. a refill or a treatment not linked yet).'}
          {kind === 'damaged' && 'Broken, spilled or expired — removed from stock. Expired stock is taken first.'}
          {kind === 'count' && 'You counted the shelf — set the exact amount you have now.'}
          {kind === 'transfer' && 'Send stock to another location. Expiry dates go with it.'}
        </p>
        {needLoc && <LocationSelect id="mv-loc" value={loc} onChange={setLoc} branches={branches} label={kind === 'transfer' ? 'From' : 'Location'} />}
        {kind === 'transfer' && (
          <div className="space-y-1.5">
            <Label htmlFor="mv-to">To</Label>
            <select id="mv-to" className={selectCls} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a location…</option>
              {branches.filter((b) => b.id !== here).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="mv-q">{kind === 'count' ? 'Counted amount' : 'Quantity'}</Label>
            <div className="relative"><Input id="mv-q" autoFocus type="number" min={0} step="any" value={qty} onChange={(e) => setQty(e.target.value)} className="pr-14" /><span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] text-gray-400">{item.unit}</span></div>
          </div>
          <div className="space-y-1.5">
            <Label>{kind === 'transfer' ? 'Left here' : 'After this'}</Label>
            <p className="flex h-9 items-center rounded-[10px] bg-[#f6f5fb] px-3 text-sm font-semibold text-gray-900 dark:bg-white/5">{preview === null ? '—' : `${qtyText(preview)} ${item.unit}`}</p>
          </div>
        </div>
        <div className="space-y-1.5"><Label htmlFor="mv-n">Note <span className="text-gray-400">(optional)</span></Label><Input id="mv-n" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason" /></div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {kind === 'transfer' ? 'Send' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

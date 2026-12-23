'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ArrowDown, ArrowUp, Loader2, Plus, Trash2 } from 'lucide-react'
import { useConfirm } from '@/components/ConfirmProvider'

export type Category = { id: string; name: string; sort: number }

/** Add, rename, reorder and remove service categories. Services in a removed category become uncategorised. */
export function CategoriesDialog({ open, onOpenChange, ownerId, categories, onChanged }: {
  open: boolean; onOpenChange: (o: boolean) => void; ownerId: string; categories: Category[]; onChanged: () => void
}) {
  const askConfirm = useConfirm()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>, ok?: string) {
    setBusy(true)
    const { error } = await fn()
    setBusy(false)
    if (error) { toast.error(/service_categories_owner_name|duplicate/.test(error.message) ? 'You already have a category with that name' : error.message); return false }
    if (ok) toast.success(ok)
    onChanged()
    return true
  }

  async function add() {
    const n = name.trim()
    if (!n) return
    const sort = categories.length ? Math.max(...categories.map((c) => c.sort)) + 1 : 0
    if (await run(() => createClient().from('service_categories').insert({ owner_id: ownerId, name: n, sort }))) setName('')
  }

  async function move(i: number, dir: -1 | 1) {
    const a = categories[i], b = categories[i + dir]
    if (!a || !b) return
    const sb = createClient()
    await run(async () => {
      const r1 = await sb.from('service_categories').update({ sort: b.sort === a.sort ? a.sort + dir : b.sort }).eq('id', a.id)
      if (r1.error) return r1
      return sb.from('service_categories').update({ sort: a.sort }).eq('id', b.id)
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Service categories</DialogTitle></DialogHeader>
        <p className="-mt-2 text-xs text-gray-500">Group your menu (Hair, Nails, Facials…). Clients see services under these headings when they book online.</p>
        <div className="space-y-1.5">
          {categories.length === 0 && <p className="py-3 text-center text-sm text-gray-400">No categories yet</p>}
          {categories.map((c, i) => (
            <div key={c.id} className="flex items-center gap-1.5">
              <Input defaultValue={c.name} maxLength={60} className="h-9"
                onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== c.name) void run(() => createClient().from('service_categories').update({ name: v }).eq('id', c.id)) }} />
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0 || busy} className="rounded-md p-2 text-gray-400 hover:bg-gray-100 disabled:opacity-30" aria-label={`Move ${c.name} up`}><ArrowUp className="size-3.5" /></button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === categories.length - 1 || busy} className="rounded-md p-2 text-gray-400 hover:bg-gray-100 disabled:opacity-30" aria-label={`Move ${c.name} down`}><ArrowDown className="size-3.5" /></button>
              <button type="button" disabled={busy} className="rounded-md p-2 text-gray-400 hover:bg-red-50 hover:text-red-500" aria-label={`Remove ${c.name}`}
                onClick={async () => { if (await askConfirm({ title: `Remove “${c.name}”?`, body: 'Its services stay, without a category.', confirmLabel: 'Remove', danger: true })) void run(() => createClient().from('service_categories').delete().eq('id', c.id), 'Category removed') }}>
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New category, e.g. Hair" maxLength={60} className="h-9"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add() } }} />
          <Button type="button" onClick={add} disabled={busy || !name.trim()} className="h-9 gap-1">{busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add</Button>
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

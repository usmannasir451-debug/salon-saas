'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { toLayout, type Layout, type LayoutItem } from '@/lib/dashboard-layout'

export type LayoutData = { mine: Layout | null; salon: Layout | null; can_set_salon: boolean }

/**
 * Choose which cards show on Home and in what order. Everyone can save their own arrangement;
 * the owner can also save it as the salon default, which everyone without their own sees.
 */
export function CustomizeDashboard({ open, onOpenChange, items, data, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void
  items: LayoutItem[]; data: LayoutData | null
  onSaved: (d: LayoutData) => void
}) {
  const [list, setList] = useState<LayoutItem[]>([])
  const [busy, setBusy] = useState(false)
  const [was, setWas] = useState(false)
  if (open !== was) { setWas(open); if (open) setList(items) }

  const move = (i: number, d: -1 | 1) => setList((l) => {
    const j = i + d
    if (j < 0 || j >= l.length) return l
    const n = [...l]; [n[i], n[j]] = [n[j], n[i]]; return n
  })
  const toggle = (i: number) => setList((l) => l.map((w, k) => (k === i ? { ...w, hidden: !w.hidden } : w)))

  async function reload() {
    const { data: d } = await createClient().rpc('dashboard_layout_get')
    if (d) onSaved(d as LayoutData)
  }
  async function save(scope: 'me' | 'salon') {
    setBusy(true)
    const { error } = await createClient().rpc('dashboard_layout_save', { p_layout: toLayout(list), p_scope: scope })
    setBusy(false)
    if (error) { toast.error(error.message.includes('dashboard_layout') ? 'Customizing needs the 15 Dec database update (20261215_dashboard_layouts.sql).' : error.message.includes('NOT_ALLOWED') ? 'Only the owner can change the salon default' : 'Couldn’t save the layout'); return }
    toast.success(scope === 'salon' ? 'Saved as the salon default' : 'Saved for you')
    await reload(); onOpenChange(false)
  }
  async function reset() {
    setBusy(true)
    const { error } = await createClient().rpc('dashboard_layout_reset')
    setBusy(false)
    if (error) { toast.error('Couldn’t reset the layout'); return }
    toast.success(data?.salon ? 'Back to the salon default' : 'Back to the standard layout')
    await reload(); onOpenChange(false)
  }

  const shown = list.filter((w) => !w.hidden).length
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Customize Home</DialogTitle>
          <DialogDescription>
            {data?.can_set_salon
              ? 'Choose the cards and their order. Save it just for you, or as the salon default that your team sees unless they arrange their own.'
              : 'Choose the cards and their order. This only changes your own Home.'}
          </DialogDescription>
        </DialogHeader>
        <ul className="max-h-[55vh] divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
          {list.map((w, i) => (
            <li key={w.id} className="flex items-center gap-3 px-3 py-2">
              <input id={`cw-${w.id}`} type="checkbox" checked={!w.hidden} onChange={() => toggle(i)} className="size-4 accent-[#3c3591]" />
              <label htmlFor={`cw-${w.id}`} className={`flex-1 text-sm ${w.hidden ? 'text-gray-400' : 'text-gray-900'}`}>{w.label}</label>
              <button type="button" aria-label={`Move ${w.label} up`} disabled={i === 0} onClick={() => move(i, -1)}
                className="flex size-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 disabled:opacity-30"><ArrowUp className="size-4" /></button>
              <button type="button" aria-label={`Move ${w.label} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}
                className="flex size-8 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 disabled:opacity-30"><ArrowDown className="size-4" /></button>
            </li>
          ))}
        </ul>
        <p className="text-xs text-gray-500">{shown} of {list.length} cards shown. Cards for parts of SnipForce you can’t use never appear.</p>
        <div className="flex flex-wrap items-center gap-2">
          {data?.mine && <Button variant="ghost" size="sm" disabled={busy} onClick={reset}>{data.salon ? 'Use salon default' : 'Reset to standard'}</Button>}
          <div className="ml-auto flex gap-2">
            {data?.can_set_salon ? (
              <>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => save('me')}>Save just for me</Button>
                <Button size="sm" disabled={busy} onClick={() => save('salon')}>Save as salon default</Button>
              </>
            ) : <Button size="sm" disabled={busy} onClick={() => save('me')}>Save</Button>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

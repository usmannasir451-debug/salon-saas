'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type HeldCart = {
  id: string; branch_id: string | null; label: string | null; client_name: string | null; client_phone: string | null
  item_count: number; total: number; created_by_name: string | null; created_at: string
}

const DAY_END = 'Held orders are cleared at the end of the day.'

/** Park the current order under a name, to finish later (from any till at this location). */
export function HoldCartDialog({ open, onOpenChange, defaultLabel, busy, onHold }: {
  open: boolean; onOpenChange: (o: boolean) => void; defaultLabel: string; busy: boolean; onHold: (label: string) => void
}) {
  const [label, setLabel] = useState('')
  useEffect(() => { if (open) setLabel('') }, [open])
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Hold this order</DialogTitle>
          <DialogDescription>Nothing is charged and no stock is used. Pick it up from Held orders when the client is ready. {DAY_END}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onHold(label.trim() || defaultLabel) }}>
          <div className="space-y-1.5">
            <Label htmlFor="hold-label">Name it <span className="font-normal text-gray-500">(optional)</span></Label>
            <Input id="hold-label" value={label} maxLength={60} autoFocus onChange={(e) => setLabel(e.target.value)} placeholder={defaultLabel} />
          </div>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Holding…' : 'Hold order'}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Orders on hold at this location: resume one into the till, or discard it. */
export function HeldCartsDialog({ open, onOpenChange, carts, money, timeZone, busyId, onResume, onDiscard }: {
  open: boolean; onOpenChange: (o: boolean) => void; carts: HeldCart[]; money: (n: number) => string; timeZone: string
  busyId: string | null; onResume: (c: HeldCart) => void; onDiscard: (c: HeldCart) => void
}) {
  const time = (iso: string) => new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone }).format(new Date(iso))
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Held orders</DialogTitle>
          <DialogDescription>{DAY_END}</DialogDescription>
        </DialogHeader>
        {carts.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-300 py-10 text-center text-sm text-gray-500">No orders on hold. Use Hold under the order to park one.</p>
        ) : (
          <ul className="max-h-[60vh] divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
            {carts.map((c) => (
              <li key={c.id} className="flex items-center gap-3 px-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-gray-900">{c.label || c.client_name || 'Order on hold'}</p>
                  <p className="truncate text-xs text-gray-500">
                    {[c.label && c.client_name ? c.client_name : null, `${c.item_count} item${c.item_count === 1 ? '' : 's'}`, `held ${time(c.created_at)}`, c.created_by_name ? `by ${c.created_by_name}` : null].filter(Boolean).join(', ')}
                  </p>
                </div>
                <span className="text-sm font-semibold text-gray-900">{money(c.total)}</span>
                <Button size="sm" variant="ghost" className="text-gray-600" disabled={!!busyId} onClick={() => onDiscard(c)}>Discard</Button>
                <Button size="sm" disabled={!!busyId} onClick={() => onResume(c)}>{busyId === c.id ? 'Opening…' : 'Resume'}</Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}

'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { saleError } from '@/lib/checkout/sale'
import { differenceText, shiftMoney, type ShiftCurrent, type ShiftSummary } from '@/lib/shifts'
import { ShiftReportView } from '@/components/shifts/ShiftReportView'

const num = (v: string) => Math.round((parseFloat(v) || 0) * 100) / 100
const rpcError = (m: string) => (m.includes('shift_') ? 'Shifts need the 14 Dec database update (20261214_shifts.sql).' : saleError(m))

/** Open the drawer: count the starting cash (float). */
export function OpenShiftDialog({ open, onOpenChange, branchId, branchName, currency, onOpened }: {
  open: boolean; onOpenChange: (o: boolean) => void; branchId: string | null; branchName?: string | null; currency: string; onOpened: (c: ShiftCurrent) => void
}) {
  const [float, setFloat] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [was, setWas] = useState(false)
  if (open !== was) { setWas(open); if (open) { setFloat(''); setNote('') } }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    const { data, error } = await createClient().rpc('shift_open', { p_branch: branchId, p_float: num(float), p_note: note.trim() || null })
    setBusy(false)
    if (error) { toast.error(rpcError(error.message)); return }
    toast.success('Shift opened')
    onOpened(data as ShiftCurrent); onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Open shift{branchName ? ` · ${branchName}` : ''}</DialogTitle>
          <DialogDescription>Count the cash in the drawer before the first sale. That’s your opening float.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="sh-float">Cash in the drawer now</Label>
            <Input id="sh-float" type="number" inputMode="decimal" min="0" step="0.01" value={float} onChange={(e) => setFloat(e.target.value)} placeholder="0.00" autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sh-onote">Note <span className="font-normal text-gray-500">(optional)</span></Label>
            <Input id="sh-onote" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </div>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Opening…' : `Open shift with ${shiftMoney(num(float), currency)}`}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Cash put in, taken out, or paid to staff as tips (the tips list suggests what each person earned this shift). */
export function CashMoveDialog({ open, onOpenChange, kind, shift, staff, currency, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; kind: 'cash_in' | 'cash_out' | 'tips_payout'
  shift: ShiftSummary; staff: { id: string; name: string }[]; currency: string; onSaved: (c: ShiftCurrent) => void
}) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [staffId, setStaffId] = useState('')
  const [busy, setBusy] = useState(false)
  const [was, setWas] = useState(false)
  if (open !== was) { setWas(open); if (open) { setAmount(''); setReason(''); setStaffId('') } }
  const owed = (id: string) => { const t = shift.tips.find((x) => x.staff_id === id); return t ? Math.max(0, Number(t.earned) - Number(t.paid)) : 0 }
  const title = kind === 'cash_in' ? 'Cash in' : kind === 'cash_out' ? 'Cash out' : 'Pay tips to staff'
  const problem = num(amount) <= 0 ? 'Enter an amount' : kind === 'tips_payout' ? (!staffId ? 'Choose who is paid' : null) : reason.trim().length < 3 ? 'Add a reason' : null

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (problem) return
    setBusy(true)
    const { data, error } = await createClient().rpc('shift_cash_move', { p_shift: shift.id, p_kind: kind, p_amount: num(amount), p_reason: reason.trim() || null, p_staff: kind === 'tips_payout' ? staffId : null })
    setBusy(false)
    if (error) { toast.error(rpcError(error.message)); return }
    toast.success(`${title}: ${shiftMoney(num(amount), currency)}`)
    onSaved(data as ShiftCurrent); onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {kind === 'cash_in' ? 'Cash added to the drawer, for example change from the bank.' : kind === 'cash_out' ? 'Cash taken from the drawer, for example shop supplies or a bank deposit.' : 'Cash taken from the drawer to pay a team member their tips.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          {kind === 'tips_payout' && (
            <div className="space-y-1.5">
              <Label htmlFor="cm-staff">Paid to</Label>
              <select id="cm-staff" value={staffId} onChange={(e) => { setStaffId(e.target.value); const o = owed(e.target.value); if (o > 0) setAmount(o.toFixed(2)) }}
                className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm">
                <option value="">Choose a team member</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.name}{owed(s.id) > 0 ? ` (tips this shift: ${shiftMoney(owed(s.id), currency)})` : ''}</option>)}
              </select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="cm-amount">Amount</Label>
            <Input id="cm-amount" type="number" inputMode="decimal" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus={kind !== 'tips_payout'} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="cm-reason">{kind === 'tips_payout' ? <>Note <span className="font-normal text-gray-500">(optional)</span></> : 'Reason'}</Label>
            <Input id="cm-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </div>
          {problem && num(amount) > 0 && <p className="text-sm text-amber-800">{problem}</p>}
          <Button type="submit" className="w-full" disabled={!!problem || busy}>{busy ? 'Saving…' : `Save ${title.toLowerCase()}`}</Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Close the shift: count the drawer first, then see how it compares with what was expected. */
export function CloseShiftDialog({ open, onOpenChange, shift, currency, onClosed }: {
  open: boolean; onOpenChange: (o: boolean) => void; shift: ShiftSummary; currency: string; onClosed: () => void
}) {
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<ShiftSummary | null>(null)
  const [was, setWas] = useState(false)
  if (open !== was) { setWas(open); if (open) { setCounted(''); setNote(''); setDone(null) } }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (counted.trim() === '') return
    setBusy(true)
    const { data, error } = await createClient().rpc('shift_close', { p_shift: shift.id, p_counted: num(counted), p_note: note.trim() || null })
    setBusy(false)
    if (error) { toast.error(rpcError(error.message)); return }
    const s = data as ShiftSummary
    setDone(s)
    toast.success(`Shift closed. ${differenceText(s.difference, currency)}`)
    onClosed()
  }
  const print = (paper: '80' | 'a4') => window.open(`/print/shift/${shift.id}?paper=${paper}&auto=1`, '_blank', 'noopener')

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{done ? 'Shift closed' : 'Close shift'}</DialogTitle>
          <DialogDescription>{done ? differenceText(done.difference, currency) : 'Count all the cash in the drawer and enter the total.'}</DialogDescription>
        </DialogHeader>
        {done ? (
          <div className="space-y-3">
            <div className="max-h-[55vh] overflow-y-auto rounded-lg border border-gray-200 p-3"><ShiftReportView s={done} /></div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => print('80')}>Print receipt</Button>
              <Button size="sm" variant="outline" onClick={() => print('a4')}>A4 / PDF</Button>
              <Button size="sm" className="ml-auto" onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="sh-counted">Cash counted</Label>
              <Input id="sh-counted" type="number" inputMode="decimal" min="0" step="0.01" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sh-cnote">Note <span className="font-normal text-gray-500">(optional, e.g. why it’s short)</span></Label>
              <Input id="sh-cnote" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </div>
            <Button type="submit" className="w-full" disabled={busy || counted.trim() === ''}>{busy ? 'Closing…' : 'Close shift'}</Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

'use client'
// Correct a day: change or remove a shift, add a forgotten one, or change the day's status. The reason is kept with
// the old and new values. It applies at once for people who may approve; otherwise it waits for approval.
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apError, timeIn, zonedHm, zonedIso, type DayRow } from '@/lib/ap'
import { Field, inputCls, selCls } from './ApShell'

type Kind = 'edit_entry' | 'add_entry' | 'delete_entry' | 'status'
const addDay = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }

export function CorrectionDialog({ row, date, tz, branchId, branches, onClose, onDone }: {
  row: DayRow | null; date: string; tz: string; branchId: string | null; branches: { id: string; name: string }[]
  onClose: () => void; onDone: () => void
}) {
  const [kind, setKind] = useState<Kind>('edit_entry')
  const [entryId, setEntryId] = useState('')
  const [tin, setTin] = useState('10:00'); const [tout, setTout] = useState('18:00'); const [outNext, setOutNext] = useState(false)
  const [brk, setBrk] = useState('0'); const [status, setStatus] = useState('present'); const [reason, setReason] = useState('')
  const [branch, setBranch] = useState(''); const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!row) return
    const first = row.entries[0]
    setKind(first ? 'edit_entry' : 'status'); setEntryId(first?.id ?? ''); setReason('')
    setStatus(row.status && row.status !== 'unmarked' && row.status !== 'late' ? (row.status === 'leave' && row.leave_kind ? `leave_${row.leave_kind}` : row.status) : 'present')
    setBranch(branchId ?? (row.branch_ids?.length === 1 ? row.branch_ids[0] : ''))
  }, [row, branchId])
  useEffect(() => {
    const e = row?.entries.find((x) => x.id === entryId)
    if (e) {
      setTin(zonedHm(e.clock_in, tz))
      setTout(e.clock_out ? zonedHm(e.clock_out, tz) : '18:00')
      setOutNext(!!e.clock_out && zonedHm(e.clock_out, tz) < zonedHm(e.clock_in, tz))
      setBrk(String(e.break_minutes ?? 0))
    } else if (kind === 'add_entry') { setTin('10:00'); setTout('18:00'); setOutNext(false); setBrk('0') }
  }, [entryId, kind, row, tz])

  if (!row) return null
  const hasEntries = row.entries.length > 0
  async function save() {
    if (!row) return
    setSaving(true)
    const p: Record<string, unknown> = { staff_id: row.staff_id, date, kind, reason }
    if (kind === 'edit_entry' || kind === 'delete_entry') p.entry_id = entryId
    if (kind === 'edit_entry' || kind === 'add_entry') {
      p.clock_in = zonedIso(date, tin, tz); p.clock_out = zonedIso(outNext ? addDay(date, 1) : date, tout, tz); p.break_minutes = Number(brk) || 0
      if (kind === 'add_entry' && branch) p.branch_id = branch
    }
    if (kind === 'status') {
      if (status === '') { p.status = null } else if (status.startsWith('leave_')) { p.status = 'leave'; p.leave_kind = status.slice(6) } else p.status = status
    }
    const { data, error } = await createClient().rpc('att_correct', { p })
    setSaving(false)
    if (error) { toast.error(apError(error)); return }
    toast.success((data as { status: string }).status === 'approved' ? 'Correction saved' : 'Correction sent for approval')
    onDone()
  }
  const kindBtn = (k: Kind, l: string, disabled = false) => (
    <button type="button" disabled={disabled} onClick={() => { setKind(k); if ((k === 'edit_entry' || k === 'delete_entry') && !entryId) setEntryId(row.entries[0]?.id ?? '') }}
      aria-pressed={kind === k} className={`rounded-md px-2.5 py-1.5 text-[13px] font-medium disabled:opacity-40 ${kind === k ? 'bg-[#1b1a3f] text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>{l}</button>
  )

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Correct {row.name} · {new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {kindBtn('edit_entry', 'Change a shift', !hasEntries)}{kindBtn('add_entry', 'Add a shift')}{kindBtn('delete_entry', 'Remove a shift', !hasEntries)}{kindBtn('status', 'Change status')}
          </div>
          {(kind === 'edit_entry' || kind === 'delete_entry') && (
            <Field label="Shift">
              <select className={`${selCls} w-full`} value={entryId} onChange={(e) => setEntryId(e.target.value)}>
                {row.entries.map((e) => <option key={e.id} value={e.id}>{timeIn(e.clock_in, tz)} – {e.clock_out ? timeIn(e.clock_out, tz) : 'still clocked in'}</option>)}
              </select>
            </Field>
          )}
          {(kind === 'edit_entry' || kind === 'add_entry') && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Clock in"><input type="time" className={inputCls} value={tin} onChange={(e) => setTin(e.target.value)} /></Field>
              <Field label="Clock out"><input type="time" className={inputCls} value={tout} onChange={(e) => setTout(e.target.value)} /></Field>
              <label className="col-span-2 flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="size-4" checked={outNext} onChange={(e) => setOutNext(e.target.checked)} /> Clock-out was after midnight</label>
              <Field label="Break (minutes)"><input type="number" min={0} className={inputCls} value={brk} onChange={(e) => setBrk(e.target.value)} /></Field>
              {kind === 'add_entry' && branches.length > 0 && (
                <Field label="Location">
                  <select className={`${selCls} w-full`} value={branch} onChange={(e) => setBranch(e.target.value)}>
                    <option value="">—</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </Field>
              )}
            </div>
          )}
          {kind === 'status' && (
            <Field label="Status for the day">
              <select className={`${selCls} w-full`} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="present">Present</option><option value="half_day">Half day</option><option value="absent">Absent</option>
                <option value="leave">Leave (by your pay rules)</option><option value="leave_paid">Leave — paid</option><option value="leave_unpaid">Leave — unpaid</option>
                <option value="holiday">Holiday</option><option value="">Not marked</option>
              </select>
            </Field>
          )}
          <Field label="Reason" hint="Kept with the change, for whoever approves it and for the record.">
            <textarea className="min-h-[64px] w-full rounded-md border border-input bg-white p-2.5 text-sm" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to clock out" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={save} disabled={saving || reason.trim().length < 3 || ((kind === 'edit_entry' || kind === 'delete_entry') && !entryId)}>
              {kind === 'delete_entry' ? 'Remove shift' : 'Save correction'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

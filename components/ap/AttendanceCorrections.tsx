'use client'
// Corrections: what changed, why, who asked and who decided. People who may approve approve or reject here.
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { PageLoader } from '@/components/brand/BrandLoader'
import { apError, hm, STATUS_LABEL, timeIn, type DayStatus } from '@/lib/ap'
import { useAp, Empty } from './ApShell'

type Corr = {
  id: string; staff_name: string; business_date: string; kind: 'edit_entry' | 'add_entry' | 'delete_entry' | 'status'
  original: Record<string, string | number | null> | null; proposed: Record<string, string | number | null>; reason: string
  status: 'pending' | 'approved' | 'rejected'; requested_at: string; requested_by: string | null; decided_at: string | null; decided_by: string | null
  decision_note: string | null; mine: boolean; locked: boolean
}

export function describeCorrection(c: Pick<Corr, 'kind' | 'original' | 'proposed'>, tz: string): string {
  const shift = (x: Record<string, string | number | null> | null) => x ? `${timeIn(x.clock_in as string, tz)} – ${x.clock_out ? timeIn(x.clock_out as string, tz) : 'no clock-out'}${Number(x.break_minutes) ? `, ${hm(Number(x.break_minutes))} break` : ''}` : '—'
  const st = (x: Record<string, string | number | null> | null) => x?.status ? STATUS_LABEL[x.status as DayStatus] + (x.leave_kind ? ` (${x.leave_kind})` : '') : 'Not marked'
  if (c.kind === 'edit_entry') return `Shift ${shift(c.original)} → ${shift(c.proposed)}`
  if (c.kind === 'add_entry') return `Add shift ${shift(c.proposed)}`
  if (c.kind === 'delete_entry') return `Remove shift ${shift(c.original)}`
  return `${st(c.original)} → ${st(c.proposed)}`
}

export function AttendanceCorrections({ onChanged }: { onChanged: () => void }) {
  const { ctx, can } = useAp()
  const [filter, setFilter] = useState<'pending' | 'approved' | 'rejected' | ''>('pending')
  const [rows, setRows] = useState<Corr[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('att_corrections_list', { p_status: filter || null, p_from: null, p_to: null })
    if (error) { toast.error(apError(error)); setRows([]); return }
    setRows(data as Corr[])
  }, [filter])
  useEffect(() => { setRows(null); void load() }, [load])

  const [rejecting, setRejecting] = useState<string | null>(null)
  const [note, setNote] = useState('')
  async function decide(c: Corr, approve: boolean) {
    setBusy(c.id)
    const { error } = await createClient().rpc('att_correction_decide', { p_id: c.id, p_approve: approve, p_note: approve ? null : note.trim() || null })
    setBusy(null); setRejecting(null); setNote('')
    if (error) { toast.error(apError(error)); return }
    toast.success(approve ? 'Approved — the record is updated' : 'Rejected')
    void load(); onChanged()
  }
  const fbtn = (v: typeof filter, l: string) => <button key={l} type="button" aria-pressed={filter === v} onClick={() => setFilter(v)} className={`h-8 rounded-md px-3 text-[13px] font-medium ${filter === v ? 'bg-[#1b1a3f] text-white' : 'text-gray-600 hover:bg-gray-100'}`}>{l}</button>

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1">{fbtn('pending', 'Waiting')}{fbtn('approved', 'Approved')}{fbtn('rejected', 'Rejected')}{fbtn('', 'All')}
        <p className="ml-auto text-xs text-gray-500">{ctx.attendance_policy.corrections_need_approval ? 'Corrections need approval unless made by someone who may approve.' : 'Corrections apply straight away (Settings).'}</p></div>
      {!rows ? <PageLoader className="min-h-[20vh]" /> : rows.length === 0 ? <Empty title={filter === 'pending' ? 'Nothing waiting for approval' : 'No corrections'} body="Corrections are made from a day on the Today tab." /> : (
        <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {rows.map((c) => (
            <div key={c.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <div className="min-w-[220px] flex-1">
                <p className="text-sm font-medium text-gray-900">{c.staff_name} · {new Date(c.business_date + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</p>
                <p className="mt-0.5 text-sm text-gray-700">{describeCorrection(c, ctx.timezone)}</p>
                <p className="mt-1 text-xs text-gray-500">“{c.reason}” — {c.mine ? 'you' : c.requested_by}, {new Date(c.requested_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: ctx.timezone })}</p>
                {c.status !== 'pending' && <p className="mt-0.5 text-xs text-gray-500">{c.status === 'approved' ? 'Approved' : 'Rejected'} by {c.decided_by ?? '—'}{c.decision_note ? `: ${c.decision_note}` : ''}</p>}
              </div>
              <div className="flex items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${c.status === 'pending' ? 'bg-amber-50 text-amber-800' : c.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-600'}`}>{c.status === 'pending' ? 'Waiting' : c.status === 'approved' ? 'Approved' : 'Rejected'}</span>
                {c.status === 'pending' && can('attendance_approve') && !c.locked && (rejecting === c.id ? (
                  <>
                    <input autoFocus aria-label="Why is it rejected?" placeholder="Why? (optional)" className="h-8 w-48 rounded-md border border-input px-2 text-sm" value={note} onChange={(e) => setNote(e.target.value)} />
                    <Button size="sm" variant="outline" onClick={() => { setRejecting(null); setNote('') }}>Cancel</Button>
                    <Button size="sm" variant="destructive" disabled={busy === c.id} onClick={() => decide(c, false)}>Reject</Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => setRejecting(c.id)}>Reject</Button>
                    <Button size="sm" disabled={busy === c.id} onClick={() => decide(c, true)}>Approve</Button>
                  </>
                ))}
                {c.status === 'pending' && c.locked && <span className="text-xs text-gray-500">Pay approved — locked</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AttendanceSettings() {
  const { ctx, reload } = useAp()
  const [p, setP] = useState(ctx.attendance_policy)
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const { error } = await createClient().rpc('attendance_settings_save', { p })
    setSaving(false)
    if (error) { toast.error(apError(error)); return }
    toast.success('Attendance rules saved'); reload()
  }
  const num = (k: 'late_grace' | 'early_grace' | 'overtime_min' | 'day_hours', label: string, hint: string, max: number, step = 1) => (
    <label className="block space-y-1 text-sm">
      <span className="font-medium text-gray-800">{label}</span>
      <input type="number" min={0} max={max} step={step} className="h-9 w-32 rounded-md border border-input px-2.5" value={p[k]} onChange={(e) => setP({ ...p, [k]: Number(e.target.value) })} />
      <span className="block text-xs text-gray-500">{hint}</span>
    </label>
  )
  return (
    <div className="max-w-2xl space-y-5 rounded-lg border border-gray-200 bg-white p-5">
      <div className="grid gap-5 sm:grid-cols-2">
        {num('late_grace', 'Late after (minutes)', 'Clocking in this long after the start of someone’s hours counts as late.', 120)}
        {num('early_grace', 'Left early after (minutes)', 'Clocking out this long before the end of their hours counts as leaving early.', 120)}
        {num('day_hours', 'Working day (hours)', 'For people without set hours: the length of a normal day.', 16, 0.5)}
        {num('overtime_min', 'Overtime from (minutes)', 'Time past a day’s hours counts as overtime once it reaches this.', 240)}
      </div>
      <label className="flex items-start gap-2.5 text-sm">
        <input type="checkbox" className="mt-0.5 size-4" checked={p.corrections_need_approval} onChange={(e) => setP({ ...p, corrections_need_approval: e.target.checked })} />
        <span><span className="font-medium text-gray-800">Corrections need approval</span><span className="block text-xs text-gray-500">When on, a correction by someone who can’t approve waits until someone who can approves it.</span></span>
      </label>
      <p className="text-xs text-gray-500">Each person’s working hours (used for late, early and overtime) are set in Calendar → staff hours. Pay rules for absence and leave are in Payroll → Pay rules.</p>
      <Button onClick={save} disabled={saving}>Save rules</Button>
    </div>
  )
}
